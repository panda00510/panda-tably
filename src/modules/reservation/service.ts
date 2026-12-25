import { and, eq } from "drizzle-orm";
import { dateInput } from "@/lib/input";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { addDays, zonedParts } from "@/lib/time";
import { listBlocks, listTables } from "@/modules/branch-tables";
import { getBranch, getOpenIntervals, type OpenInterval } from "@/modules/branches";
import { getAvailableSlots, type BookingRules } from "./availability";
import { bookingRulesSchema, DEFAULT_BOOKING_RULES, type BookingRulesInput } from "./rules";
import { reservationRules } from "./schema";

/** 门店订座规则；没保存过就是默认值。 */
export async function getBookingRules(branchId: number, exec: Pick<typeof db, "select"> = db): Promise<Required<BookingRules>> {
  const [row] = await exec
    .select()
    .from(reservationRules)
    .where(and(eq(reservationRules.brandId, CURRENT_BRAND_ID), eq(reservationRules.branchId, branchId)));
  if (!row) return { ...DEFAULT_BOOKING_RULES };
  const { slotMinutes, durationMinutes, minLeadMinutes, maxDaysAhead, minParty, maxParty, turnoverMinutes } = row;
  return { slotMinutes, durationMinutes, minLeadMinutes, maxDaysAhead, minParty, maxParty, turnoverMinutes };
}

/** 保存订座规则（整组覆盖）。入参不可信，不合法抛 ZodError；门店不存在抛 Error。只影响之后的新预订，已有预订不动。 */
export async function updateBookingRules(
  branchId: number,
  input: unknown,
  exec: Pick<typeof db, "select" | "insert"> = db,
): Promise<Required<BookingRules>> {
  const rules: BookingRulesInput = bookingRulesSchema.parse(input);
  if (!(await getBranch(branchId, exec))) throw new Error(`Branch ${branchId} not found`);
  await exec
    .insert(reservationRules)
    .values({ ...rules, branchId, brandId: CURRENT_BRAND_ID })
    .onConflictDoUpdate({ target: reservationRules.branchId, set: { ...rules, updatedAt: new Date() } });
  return getBookingRules(branchId, exec);
}


/**
 * 某门店某天（门店本地日期）某人数的可订起始时间，升序。把真实数据接到 getAvailableSlots 的纯函数上：
 * 营业区间（特殊日期优先于每周时段）、订座规则、在用桌台、以及与整个营业窗口相交的占用——
 * 包括前一晚跨午夜延续过来的占用（按时间范围查，不按日期等值查）。
 * 门店不存在 / 已停业 / 日期格式不对 / 人数不合规则，一律返回空数组。这是读时快照，真正防撞单在创建预订时（M3.2）。
 */
export async function getBranchAvailability(
  branchId: number,
  date: string,
  partySize: number,
  now: Date = new Date(),
  opts: AvailabilityOpts = {},
): Promise<Date[]> {
  const ctx = await loadBookingContext(branchId, date);
  if (!ctx) return [];
  const { branch, intervals, tables } = ctx;
  const rules = slotRules(ctx.rules, opts);

  const blocks = await listBlocks(branchId, blockWindow(intervals, rules));

  return daySlots(
    { timeZone: branch.timezone, rules, intervals, tables },
    date,
    partySize,
    now,
    blocks.filter((b) => !(opts.ignoreReservationId !== undefined && b.source === "reservation" && b.refId === opts.ignoreReservationId)),
  );
}

/** 占用只需覆盖 [最早开门, 最晚打烊 + 清台缓冲)：之前开始、延续进窗口的占用天然与窗口相交。intervals 不能为空。 */
export const blockWindow = (intervals: readonly OpenInterval[], rules: Required<BookingRules>) => ({
  start: new Date(Math.min(...intervals.map((i) => i.start.getTime()))),
  end: new Date(Math.max(...intervals.map((i) => i.end.getTime())) + rules.turnoverMinutes * 60_000),
});

/**
 * 数据库行 → 某个营业日的可订起点。getBranchAvailability 和往后找日子（next-dates.ts）共用。
 * blocks 可以多给别的日子的：和这天的时段不相交的占用不影响结果。
 */
export function daySlots(
  day: { timeZone: string; rules: Required<BookingRules>; intervals: OpenInterval[]; tables: Awaited<ReturnType<typeof listTables>> },
  date: string,
  partySize: number,
  now: Date,
  blocks: Awaited<ReturnType<typeof listBlocks>>,
): Date[] {
  return getAvailableSlots({
    ...day,
    date,
    partySize,
    now,
    tables: day.tables.map((t) => ({ id: t.id, capacity: t.capacityMax })),
    blocks: blocks.map((b) => ({ tableId: b.tableId, start: b.during.start, end: b.during.end })),
  });
}

/**
 * 员工代客改约（M3.5）的口径：和线上订座一样看营业时间、时段格、桌台容量，
 * 但不受「最短提前量 / 最远天数 / 在线可订人数」约束（这些是对食客自助订座的限制；老客电话改约、临时加桌是常事）。
 * 起点仍不能早于现在。
 */
const staffRules = (r: Required<BookingRules>): Required<BookingRules> => ({
  ...r,
  minLeadMinutes: 0,
  maxDaysAhead: 365,
  minParty: 1,
  maxParty: 100,
});

const slotRules = (rules: Required<BookingRules>, { staff, durationMinutes }: Pick<AvailabilityOpts, "staff" | "durationMinutes">) => ({
  ...(staff ? staffRules(rules) : rules),
  ...(durationMinutes && { durationMinutes }),
});

type AvailabilityOpts = {
  /** 员工口径（见 staffRules）。 */
  staff?: boolean;
  /** 改约时把这条预订自己的占用当作空的，否则「往后挪 30 分钟」会和自己撞上。 */
  ignoreReservationId?: number;
  /** 员工改约沿用预订原来的用餐时长（规则之后改过也一样）；不给就按现在的规则。 */
  durationMinutes?: number;
};

/**
 * 这个起点是否是个合规的可订起点（不看占用，占用交给数据库的排他约束）：营业时间、特殊日期、提前量、人数、有没有够坐的桌、是否正好落在时段格上。
 * 起点属于哪个营业日：通常是本地日期；跨午夜的营业区间（周五 18:00–02:00）里的 00:30 属于前一天，所以再试前一天
 * （按日历减一天：夏令时切换日不是 24 小时）。
 * 创建预订和员工改约共用。不合规返回 null。
 */
export async function findBookableSlot(
  branchId: number,
  timeZone: string,
  startAt: Date,
  partySize: number,
  now: Date,
  opts: Pick<AvailabilityOpts, "staff" | "durationMinutes"> = {},
) {
  const local = zonedParts(startAt, timeZone).date;
  for (const date of [local, addDays(local, -1)]) {
    const ctx = await loadBookingContext(branchId, date);
    if (!ctx) continue;
    const slots = getAvailableSlots({
      date,
      partySize,
      timeZone,
      now,
      rules: slotRules(ctx.rules, opts),
      intervals: ctx.intervals,
      tables: ctx.tables.map((t) => ({ id: t.id, capacity: t.capacityMax })),
      blocks: [], // 占用交给数据库的排他约束裁决
    });
    if (slots.some((x) => x.getTime() === startAt.getTime())) return { date, ctx };
  }
  return null;
}

/**
 * 某门店某个营业日算可订时段所需的静态数据（不含占用）。getBranchAvailability 和创建预订共用同一份，规则才不会两边各写一遍。
 * 日期格式不对、门店不存在 / 已停业、当天不营业、没有在用桌台一律返回 null。
 */
export async function loadBookingContext(branchId: number, date: string) {
  if (!dateInput.safeParse(date).success) return null;
  const branch = await getBranch(branchId);
  if (!branch?.isActive) return null;

  const [rules, intervals, tables] = await Promise.all([
    getBookingRules(branchId),
    getOpenIntervals(branch, date),
    listTables(branchId),
  ]);
  if (intervals.length === 0 || tables.length === 0) return null;
  return { branch, rules, intervals, tables };
}
