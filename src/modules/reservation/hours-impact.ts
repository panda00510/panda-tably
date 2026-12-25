import { and, asc, eq, gt } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { dbId } from "@/lib/input";
import { addDays, zonedParts } from "@/lib/time";
import { getBranch, getWeeklyHours, listSpecialDates, lockBranch, resolveOpenIntervals, type SpecialDate, type WeeklyPeriod } from "@/modules/branches";
import type { AffectedBookings } from "@/modules/branches/components";
import { reservations } from "./schema";

/*
 * 改营业时间 / 特殊日期 / 停业 / 时区会让哪些已确认的预订扑空（D40）。预订本身不动、不自动取消，由员工联系客人。
 * 放在订座模块是因为依赖只能 reservation → branches，两边由 app 层的 action 拼起来。
 */

const LIST_LIMIT = 8;

export type Schedule = { weekly: readonly WeeklyPeriod[]; specials: readonly SpecialDate[] };
type Booking = { startAt: Date; endAt: Date };

/** 预订整段落在哪个营业日的某段营业区间里；放不下返回 null。跨午夜的区间归属开始那天，所以当天和前一天都要看。 */
export function openDayOf(schedule: Schedule, timeZone: string, { startAt, endAt }: Booking): string | null {
  const local = zonedParts(startAt, timeZone).date;
  const day = [addDays(local, -1), local].find((d) =>
    resolveOpenIntervals(schedule.weekly, schedule.specials.find((s) => s.date === d), d, timeZone).some((i) => i.start <= startAt && endAt <= i.end),
  );
  return day ?? null;
}

/** 还没开始、按 before 放得下而按 after 放不下的预订。本来就在营业时间外的不算，免得每次保存都被同一批打扰。 */
export function lostBookings<T extends Booking>(bookings: readonly T[], before: Schedule, after: Schedule, timeZone: string, now: Date): (T & { date: string })[] {
  return bookings.flatMap((b) => {
    if (b.startAt <= now) return [];
    const date = openDayOf(before, timeZone, b);
    return date && !openDayOf(after, timeZone, b) ? [{ ...b, date }] : [];
  });
}

/** 即将保存的改动。入参要先过 weeklyHoursSchema / specialDatesSchema。 */
export type HoursChange = { weekly: readonly WeeklyPeriod[] } | { specials: readonly SpecialDate[] } | { paused: true } | { timezone: string };

/** 界面上确认过的预订 id（来自客户端，不可信）；格式不对或超长当作什么都没确认。 */
const confirmedIds = z.array(dbId).max(10_000).catch([]);

/**
 * 保存营业时间一类改动的唯一入口：同一个事务里先锁门店行，再查受影响的预订，没有要问的才调用 save 写库。
 * 订座和改约在自己的事务里拿这一行的共享锁并复核营业时间（branches 的 isStillOpen），
 * 所以订成功的预订要么放得下新时间，要么会出现在这里的名单上。
 *
 * confirmed 是界面上确认过的预订 id：受影响的预订里有不在其中的，就返回名单、什么都不改；否则保存并返回 null。
 * save 里只能用传给它的 tx。调用方必须先查过权限：名单里有客人姓名。
 */
export async function saveUnlessBookingsLost(
  branchId: number,
  change: HoursChange,
  confirmed: unknown,
  save: (tx: Tx) => Promise<unknown>,
  now = new Date(),
): Promise<AffectedBookings | null> {
  return db.transaction(async (tx) => {
    await lockBranch(tx, branchId);
    const affected = await findAffected(tx, branchId, change, confirmed, now);
    if (!affected) await save(tx);
    return affected;
  });
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function findAffected(tx: Tx, branchId: number, change: HoursChange, confirmed: unknown, now: Date): Promise<AffectedBookings | null> {
  const branch = await getBranch(branchId, tx);
  if (!branch) return null; // 门店不存在：留给保存那一步报错
  const { timezone } = branch;
  if ("timezone" in change && change.timezone === timezone) return null;
  const today = zonedParts(now, timezone).date;
  const upcoming = await tx
    .select({ id: reservations.id, startAt: reservations.startAt, endAt: reservations.endAt, guestName: reservations.guestName, partySize: reservations.partySize })
    .from(reservations)
    .where(and(eq(reservations.brandId, CURRENT_BRAND_ID), eq(reservations.branchId, branchId), eq(reservations.status, "confirmed"), gt(reservations.startAt, now)))
    .orderBy(asc(reservations.startAt), asc(reservations.id));
  const weekly = await getWeeklyHours(branchId, tx);
  const specials = await listSpecialDates(branchId, { from: addDays(today, -1) }, tx); // 昨天的也要：跨午夜营业到今天凌晨

  const before = { weekly, specials };
  // 停业和改时区：每一条还没开始的预订都要给人看（改时区后，客人眼里的钟点全变了）。
  const lost =
    "paused" in change || "timezone" in change
      ? upcoming.map((b) => ({ ...b, date: openDayOf(before, timezone, b) ?? zonedParts(b.startAt, timezone).date }))
      : lostBookings(
          upcoming,
          before,
          {
            weekly: "weekly" in change ? change.weekly : weekly,
            // 保存特殊日期只替换今天及以后的，之前的原样保留。
            specials: "specials" in change ? [...specials.filter((s) => s.date < today), ...change.specials.filter((s) => s.date >= today)] : specials,
          },
          timezone,
          now,
        );

  const seen = new Set(confirmedIds.parse(confirmed));
  if (lost.every((b) => seen.has(b.id))) return null;
  return {
    branchId,
    timeZone: timezone,
    count: lost.length,
    ids: lost.map((b) => b.id),
    items: lost.slice(0, LIST_LIMIT).map(({ id, date, startAt, guestName, partySize }) => ({ id, date, startAt, guestName, partySize })),
  };
}
