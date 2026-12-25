import { and, asc, eq, gte, inArray } from "drizzle-orm";
import { z, ZodError } from "zod";
import { isStorableText, textInput } from "@/lib/input";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { isUniqueViolation } from "@/lib/db/errors";
import { localizedTextInput, requiredLocalizedTextInput } from "@/i18n/localized-text-input";
import { routing, type Locale } from "@/i18n/routing";
import { addDays, zonedParts } from "@/lib/time";
import { businessDays, resolveOpenIntervals, specialDatesSchema, weeklyHoursSchema, type BusinessDay, type OpenInterval, type SpecialDate, type WeeklyPeriod } from "./hours";
import { branchHours, branchSpecialDates, branches, brandSettings } from "./schema";

export type Branch = typeof branches.$inferSelect;
export type BrandSettings = { defaultLocale: Locale; supportedLocales: Locale[] };

const isLocale = (l: string): l is Locale => (routing.locales as readonly string[]).includes(l);

const isTimeZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

export const createBranchSchema = z.object({
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Use lowercase letters, digits and single hyphens")
    .max(60),
  name: requiredLocalizedTextInput(),
  address: localizedTextInput().default({}),
  phone: textInput()
    .trim()
    .max(30)
    .nullable()
    .default(null)
    .transform((v) => v || null),
  timezone: z.string().refine(isTimeZone, "Unknown time zone").default("Asia/Singapore"),
});

/** 门店网址标识（slug）已被占用（含已停业门店）。 */
export class SlugTakenError extends Error {
  constructor(slug: string) {
    super(`Branch slug "${slug}" is already in use`);
  }
}

/** 新建门店（总部后台；入参不可信，先校验）。slug 重复抛 SlugTakenError（由数据库唯一索引判定，并发安全）。 */
export async function createBranch(input: z.input<typeof createBranchSchema>, exec: Pick<typeof db, "insert"> = db): Promise<Branch> {
  const data = createBranchSchema.parse(input);
  try {
    const [row] = await exec
      .insert(branches)
      .values({ ...data, brandId: CURRENT_BRAND_ID })
      .returning();
    return row!;
  } catch (e) {
    if (isUniqueViolation(e)) throw new SlugTakenError(data.slug);
    throw e;
  }
}

// slug 创建后不可改：它在食客的订座链接里，改了旧链接会失效。
export const updateBranchSchema = createBranchSchema.omit({ slug: true });

/** 修改门店资料。门店不存在返回 null。 */
export async function updateBranch(id: number, input: z.input<typeof updateBranchSchema>, exec: Pick<typeof db, "update"> = db): Promise<Branch | null> {
  const data = updateBranchSchema.parse(input);
  const [row] = await exec
    .update(branches)
    .set(data)
    .where(and(eq(branches.brandId, CURRENT_BRAND_ID), eq(branches.id, id)))
    .returning();
  return row ?? null;
}

/** 停业 / 恢复营业。停业的门店不再出现在食客端，后台数据全部保留。 */
export async function setBranchActive(id: number, isActive: boolean, exec: Pick<typeof db, "update"> = db) {
  await exec
    .update(branches)
    .set({ isActive })
    .where(and(eq(branches.brandId, CURRENT_BRAND_ID), eq(branches.id, id)));
}

/** 品牌设置。还没建行时返回代码里的默认值；库里出现代码不认识的语种会被过滤掉。 */
export async function getBrandSettings(): Promise<BrandSettings> {
  const [row] = await db.select().from(brandSettings).where(eq(brandSettings.brandId, CURRENT_BRAND_ID));
  const supported = (row?.supportedLocales ?? [...routing.locales]).filter(isLocale);
  const defaultLocale = row && isLocale(row.defaultLocale) ? row.defaultLocale : routing.defaultLocale;
  return { defaultLocale, supportedLocales: supported.length > 0 ? supported : [defaultLocale] };
}

export async function listBranches(opts: { includeInactive?: boolean } = {}): Promise<Branch[]> {
  const scope = eq(branches.brandId, CURRENT_BRAND_ID);
  return db
    .select()
    .from(branches)
    .where(opts.includeInactive ? scope : and(scope, eq(branches.isActive, true)))
    .orderBy(asc(branches.id));
}

/** 在事务里调用时必须把 tx 传进来（别的模块也一样），不然要占第二个连接。 */
export async function getBranch(id: number, exec: Pick<typeof db, "select"> = db): Promise<Branch | null> {
  const [row] = await exec
    .select()
    .from(branches)
    .where(and(eq(branches.brandId, CURRENT_BRAND_ID), eq(branches.id, id)));
  return row ?? null;
}

/** C 端订座链接用 slug 找门店；停业门店不对外。 */
export async function getActiveBranchBySlug(slug: string): Promise<Branch | null> {
  if (!isStorableText(slug)) return null;
  const [row] = await db
    .select()
    .from(branches)
    .where(and(eq(branches.brandId, CURRENT_BRAND_ID), eq(branches.slug, slug), eq(branches.isActive, true)));
  return row ?? null;
}

export async function getWeeklyHours(branchId: number, exec: Pick<typeof db, "select"> = db): Promise<WeeklyPeriod[]> {
  const rows = await exec
    .select({ weekday: branchHours.weekday, opensAt: branchHours.opensAt, closesAt: branchHours.closesAt })
    .from(branchHours)
    .where(and(eq(branchHours.brandId, CURRENT_BRAND_ID), eq(branchHours.branchId, branchId)))
    .orderBy(asc(branchHours.weekday), asc(branchHours.opensAt));
  // Postgres time 返回 "HH:MM:SS"，对外统一成 "HH:MM"。
  return rows.map((r) => ({ weekday: r.weekday, opensAt: r.opensAt.slice(0, 5), closesAt: r.closesAt.slice(0, 5) }));
}

/*
 * 门店行锁。全站加锁顺序固定：手机号咨询锁 → 预订行 → 门店行 → 桌台行（createBlock 里）。
 * - 改营业时间 / 特殊日期 / 停业 / 时区的保存拿排他锁（lockBranch），拿到后不再锁预订行或桌台行；
 * - 订座和改约拿共享锁（isStillOpen），彼此不挡，只和保存互斥。
 * 插入预订、占用时外键加的 KEY SHARE 和这两种锁都不冲突。
 */

/** 「检查 / 整批删掉再插入」的保存在这里排队：两个人同时点保存，结果是其中一份，不是两份混在一起。 */
export const lockBranch = (tx: Pick<typeof db, "select">, branchId: number) =>
  tx.select({ id: branches.id }).from(branches).where(eq(branches.id, branchId)).for("no key update");

/**
 * 订座事务里调用（写任何东西之前）：给门店行加共享锁，在锁内确认门店仍营业，
 * 且 [start, end] 仍落在营业日 date 的某一段营业区间里。事务外校验过之后、提交之前，营业时间改不了。
 */
export async function isStillOpen(tx: Pick<typeof db, "select">, branchId: number, date: string, { start, end }: OpenInterval): Promise<boolean> {
  const [branch] = await tx
    .select()
    .from(branches)
    .where(and(eq(branches.brandId, CURRENT_BRAND_ID), eq(branches.id, branchId)))
    .for("share");
  if (!branch?.isActive) return false;
  const weekly = await getWeeklyHours(branchId, tx);
  const [special] = await specialDatesOn(branchId, [date], tx);
  return resolveOpenIntervals(weekly, special, date, branch.timezone).some((i) => i.start <= start && end <= i.end);
}

/**
 * 整周替换营业时段（后台「保存营业时间」）。
 * 入参不可信：先过 weeklyHoursSchema（格式、重叠、跨午夜），不通过直接抛 ZodError，API 层转成 400。
 */
export async function replaceWeeklyHours(
  branchId: number,
  input: unknown,
  exec: Pick<typeof db, "select" | "transaction"> = db,
): Promise<WeeklyPeriod[]> {
  const periods = weeklyHoursSchema.parse(input);
  if (!(await getBranch(branchId, exec))) throw new Error(`Branch ${branchId} not found`);

  await exec.transaction(async (tx) => {
    await lockBranch(tx, branchId);
    await tx
      .delete(branchHours)
      .where(and(eq(branchHours.brandId, CURRENT_BRAND_ID), eq(branchHours.branchId, branchId)));
    if (periods.length > 0) {
      await tx.insert(branchHours).values(periods.map((p) => ({ ...p, branchId, brandId: CURRENT_BRAND_ID })));
    }
  });
  return getWeeklyHours(branchId, exec);
}

const isDate = (d: string) => z.iso.date().safeParse(d).success;

const toSpecialDate = (r: typeof branchSpecialDates.$inferSelect): SpecialDate => ({
  date: r.date,
  periods: r.periods.map((p) => ({ opensAt: p.opensAt.slice(0, 5), closesAt: p.closesAt.slice(0, 5) })),
  note: r.note,
});

const specialScope = (branchId: number) =>
  and(eq(branchSpecialDates.brandId, CURRENT_BRAND_ID), eq(branchSpecialDates.branchId, branchId));

/** 门店的特殊日期（休息 / 临时改时段），按日期升序；from（含）之前的不返回，默认全部。 */
export async function listSpecialDates(branchId: number, opts: { from?: string } = {}, exec: Pick<typeof db, "select"> = db): Promise<SpecialDate[]> {
  const rows = await exec
    .select()
    .from(branchSpecialDates)
    .where(and(specialScope(branchId), opts.from ? gte(branchSpecialDates.date, opts.from) : undefined))
    .orderBy(asc(branchSpecialDates.date));
  return rows.map(toSpecialDate);
}

/**
 * 整批替换「今天（门店本地）及以后」的特殊日期；更早的历史记录不动。
 * 入参不可信：先过 specialDatesSchema（真实日期、不重复、时段不重叠），且不能早于门店本地今天，否则抛 ZodError。
 */
export async function replaceSpecialDates(
  branchId: number,
  input: unknown,
  now: Date = new Date(),
  exec: Pick<typeof db, "select" | "transaction"> = db,
): Promise<SpecialDate[]> {
  const entries = specialDatesSchema.parse(input);
  const branch = await getBranch(branchId, exec);
  if (!branch) throw new Error(`Branch ${branchId} not found`);
  const today = zonedParts(now, branch.timezone).date;
  const past = entries.findIndex((e) => e.date < today);
  if (past >= 0) throw new ZodError([{ code: "custom", path: [past, "date"], message: "Date is in the past", input: entries[past]!.date }]);

  await exec.transaction(async (tx) => {
    await lockBranch(tx, branchId);
    await tx.delete(branchSpecialDates).where(and(specialScope(branchId), gte(branchSpecialDates.date, today)));
    if (entries.length > 0) {
      await tx.insert(branchSpecialDates).values(entries.map((e) => ({ ...e, branchId, brandId: CURRENT_BRAND_ID })));
    }
  });
  return listSpecialDates(branchId, { from: today }, exec);
}

/** 某几天里有特殊日期的那些行（按门店本地日期等值查）。 */
async function specialDatesOn(branchId: number, dates: string[], exec: Pick<typeof db, "select"> = db): Promise<SpecialDate[]> {
  const rows = await exec
    .select()
    .from(branchSpecialDates)
    .where(and(specialScope(branchId), inArray(branchSpecialDates.date, dates)));
  return rows.map(toSpecialDate);
}

/**
 * 某个营业日（门店本地日期 "YYYY-MM-DD"）的营业区间：特殊日期优先，没有就用每周时段。
 * 跨午夜时段归属开始那天。日期格式不对返回空数组。
 */
export async function getOpenIntervals(branch: Branch, date: string): Promise<OpenInterval[]> {
  if (!isDate(date)) return [];
  return (await getOpenIntervalsByDate(branch, [date]))[0]!;
}

/** 同 getOpenIntervals，一次取多天（按 dates 的顺序返回；日期须已校验）。一共两条查询，和天数无关。 */
export async function getOpenIntervalsByDate(branch: Branch, dates: string[]): Promise<OpenInterval[][]> {
  const [weekly, specials] = await Promise.all([getWeeklyHours(branch.id), specialDatesOn(branch.id, dates)]);
  return dates.map((date) => resolveOpenIntervals(weekly, specials.find((s) => s.date === date), date, branch.timezone));
}

/** [from, to]（含两端）里每个营业日的时间段，见 businessDays。一共两条查询，和天数无关。 */
export async function getBusinessDays(branch: Branch, from: string, to: string): Promise<BusinessDay[]> {
  const [weekly, specials] = await Promise.all([getWeeklyHours(branch.id), listSpecialDates(branch.id, { from: addDays(from, -1) })]);
  return businessDays(weekly, specials, branch.timezone, from, to);
}

/** now 属于哪个营业日。 */
export async function currentBusinessDate(branch: Branch, now = new Date()): Promise<string> {
  const today = zonedParts(now, branch.timezone).date;
  const { from } = (await getBusinessDays(branch, today, today))[0]!;
  return now < from ? addDays(today, -1) : today;
}

/** 某个瞬间门店是否在营业：看当天和前一天的营业区间（前一天跨午夜延续过来的也算），特殊日期同样生效。 */
export async function isBranchOpenAt(branch: Branch, instant: Date): Promise<boolean> {
  const today = zonedParts(instant, branch.timezone).date;
  const days = [addDays(today, -1), today];
  const [weekly, specials] = await Promise.all([getWeeklyHours(branch.id), specialDatesOn(branch.id, days)]);
  const t = instant.getTime();
  return days.some((d) =>
    resolveOpenIntervals(weekly, specials.find((s) => s.date === d), d, branch.timezone).some(
      (i) => i.start.getTime() <= t && t < i.end.getTime(),
    ),
  );
}
