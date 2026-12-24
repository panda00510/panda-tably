import { and, asc, eq, gt } from "drizzle-orm";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { addDays, zonedParts } from "@/lib/time";
import { getBranch, getWeeklyHours, listSpecialDates, resolveOpenIntervals, type SpecialDate, type WeeklyPeriod } from "@/modules/branches";
import type { AffectedBookings } from "@/modules/branches/components";
import { reservations } from "./schema";

/*
 * 改营业时间 / 特殊日期 / 停业会让哪些已确认的预订扑空（D40）。只算不改：预订不自动取消，由员工联系客人。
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
export type HoursChange = { weekly: readonly WeeklyPeriod[] } | { specials: readonly SpecialDate[] } | { paused: true };

/**
 * 保存前要不要先问一句：受影响的预订比 confirmed（界面上确认过的数量，来自客户端）多就返回名单，否则返回 null，可以直接保存。
 * 调用方必须先查过权限：名单里有客人姓名。
 * ponytail: 检查和保存不在一个事务里，这之间新订的那一条漏掉；要堵住得让订座和改时间抢同一把门店锁。
 */
export async function findBookingsToConfirm(branchId: number, change: HoursChange, confirmed: unknown, now = new Date()): Promise<AffectedBookings | null> {
  const branch = await getBranch(branchId);
  if (!branch) return null; // 门店不存在：留给保存那一步报错
  const { timezone } = branch;
  const today = zonedParts(now, timezone).date;
  const [upcoming, weekly, specials] = await Promise.all([
    db
      .select({ id: reservations.id, startAt: reservations.startAt, endAt: reservations.endAt, guestName: reservations.guestName, partySize: reservations.partySize })
      .from(reservations)
      .where(and(eq(reservations.brandId, CURRENT_BRAND_ID), eq(reservations.branchId, branchId), eq(reservations.status, "confirmed"), gt(reservations.startAt, now)))
      .orderBy(asc(reservations.startAt), asc(reservations.id)),
    getWeeklyHours(branchId),
    listSpecialDates(branchId, { from: addDays(today, -1) }), // 昨天的也要：跨午夜营业到今天凌晨
  ]);

  const before = { weekly, specials };
  const lost =
    "paused" in change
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

  const seen = typeof confirmed === "number" && confirmed > 0 ? confirmed : 0;
  if (lost.length <= seen) return null;
  return {
    branchId,
    timeZone: timezone,
    count: lost.length,
    items: lost.slice(0, LIST_LIMIT).map(({ id, date, startAt, guestName, partySize }) => ({ id, date, startAt, guestName, partySize })),
  };
}
