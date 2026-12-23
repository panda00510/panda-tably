import { z } from "zod";
import { dateInput, textInput } from "@/lib/input";
import { addDays, isoWeekdayOf, timeToMinutes, zonedParts, zonedToUtc } from "@/lib/time";

/**
 * 每周营业时段。一天可以有多段（午市 + 晚市）。
 * closesAt ≤ opensAt 表示跨午夜：周五 18:00–02:00 = 周五 18:00 到周六 02:00，算「周五」这个营业日。
 */
export type WeeklyPeriod = {
  weekday: number; // ISO：1=周一 … 7=周日
  opensAt: string; // "HH:MM"
  closesAt: string; // "HH:MM"
};

export type OpenInterval = { start: Date; end: Date };

const MINUTES_PER_DAY = 1440;
const MINUTES_PER_WEEK = 7 * MINUTES_PER_DAY;

/** 一段营业时间在「一周时间轴」上的位置 [start, end)，单位分钟，周一 00:00 为 0。end 可能超过一周（周日跨到周一）。 */
function weekInterval(p: WeeklyPeriod): [number, number] {
  const open = timeToMinutes(p.opensAt);
  const close = timeToMinutes(p.closesAt);
  const start = (p.weekday - 1) * MINUTES_PER_DAY + open;
  const length = close > open ? close - open : close + MINUTES_PER_DAY - open;
  return [start, start + length];
}

/** 找出第一对重叠的时段（含跨午夜、周日跨周一），没有则返回 null。 */
export function findOverlap(periods: readonly WeeklyPeriod[]): [WeeklyPeriod, WeeklyPeriod] | null {
  const spans = periods.flatMap((p) => {
    const [s, e] = weekInterval(p);
    // 再放一份平移一周的副本，处理「周日 22:00–02:00」与「周一 01:00」这类绕回周首的情况。
    return [
      { p, s, e },
      { p, s: s + MINUTES_PER_WEEK, e: e + MINUTES_PER_WEEK },
    ];
  });
  spans.sort((a, b) => a.s - b.s);
  // 和「目前延伸最远的那段」比，而不只是前一段：一段长时段可能盖住后面好几段。
  let reach = spans[0];
  for (const cur of spans.slice(1)) {
    if (reach && cur.s < reach.e && cur.p !== reach.p) return [reach.p, cur.p];
    if (!reach || cur.e > reach.e) reach = cur;
  }
  return null;
}

/** 保存营业时段时的输入校验（API 层直接复用）。 */
export const weeklyPeriodSchema = z
  .object({
    weekday: z.int().min(1).max(7),
    opensAt: z.iso.time({ precision: -1 }),
    closesAt: z.iso.time({ precision: -1 }),
  })
  .refine((p) => p.opensAt !== p.closesAt, { message: "opensAt and closesAt must differ", path: ["closesAt"] });

export const weeklyHoursSchema = z
  .array(weeklyPeriodSchema)
  .max(28)
  .superRefine((periods, ctx) => {
    const clash = findOverlap(periods);
    if (clash) {
      ctx.addIssue({
        code: "custom",
        message: `Overlapping periods: weekday ${clash[0].weekday} ${clash[0].opensAt}–${clash[0].closesAt} and weekday ${clash[1].weekday} ${clash[1].opensAt}–${clash[1].closesAt}`,
      });
    }
  });

/** 一天里的一段营业时间（不带星期），特殊日期用。closesAt ≤ opensAt 表示营业到次日。 */
export type DayPeriod = { opensAt: string; closesAt: string };

/** 把某个营业日的若干时段换算成 UTC 区间（门店本地日期 + 时区），按开始时间排序。 */
export function intervalsFromPeriods(periods: readonly DayPeriod[], date: string, timeZone: string): OpenInterval[] {
  return periods
    .map((p) => {
      const open = timeToMinutes(p.opensAt);
      const close = timeToMinutes(p.closesAt);
      return {
        start: zonedToUtc(date, open, timeZone),
        end: zonedToUtc(date, close > open ? close : close + MINUTES_PER_DAY, timeZone),
      };
    })
    .sort((a, b) => a.start.getTime() - b.start.getTime());
}

/**
 * 某个营业日（门店本地日历日）的每周营业区间，按开始时间排序。
 * 跨午夜的时段整段归属开始那天：查「周五」会得到 周五 18:00 → 周六 02:00。
 */
export function openIntervalsOn(periods: readonly WeeklyPeriod[], date: string, timeZone: string): OpenInterval[] {
  const weekday = isoWeekdayOf(date);
  return intervalsFromPeriods(
    periods.filter((p) => p.weekday === weekday),
    date,
    timeZone,
  );
}

/**
 * 特殊日期：某一天休息（periods 为空）或临时改时段，整天替换当天的每周营业时段。
 * 归属规则和每周时段一致：跨午夜的特殊时段归属开始那天；前一天延续到今天凌晨的时段属于前一天，不受今天的特殊日期影响。
 */
export type SpecialDate = { date: string; periods: DayPeriod[]; note: string };

/** 特殊日期优先，没有就用每周时段。 */
export function resolveOpenIntervals(
  weekly: readonly WeeklyPeriod[],
  special: Pick<SpecialDate, "periods"> | null | undefined,
  date: string,
  timeZone: string,
): OpenInterval[] {
  return special ? intervalsFromPeriods(special.periods, date, timeZone) : openIntervalsOn(weekly, date, timeZone);
}

/** 营业日 day 覆盖的时间段 [from, to)。 */
export type BusinessDay = { day: string; from: Date; to: Date };

/** D38：打烊后这么久以内收的款、发生的事，仍算当天这个营业日（打烊后才结账很常见）。 */
export const CLOSING_GRACE_HOURS = 3;

/**
 * [from, to]（含两端）里每个营业日的时间段（D38）。营业日 day 到「次日开始」为止，次日开始于：
 * max(次日本地 0 点, day 最后一次打烊 + CLOSING_GRACE_HOURS)，但不晚于次日第一次开门；
 * 次日休息时不晚于再下一个 0 点（保证每天的起点单调，不会出现负长度的一天）。
 * 相邻两天首尾相接，任何瞬间恰好属于一天。全站只有这一个口径（订座、候位、日结、看板）。
 */
export function businessDays(weekly: readonly WeeklyPeriod[], specials: readonly SpecialDate[], timeZone: string, from: string, to: string): BusinessDay[] {
  const special = new Map(specials.map((s) => [s.date, s]));
  const intervalsOn = (day: string) => resolveOpenIntervals(weekly, special.get(day), day, timeZone);
  const midnight = (day: string) => zonedToUtc(day, 0, timeZone).getTime();
  const startOf = (day: string) => {
    const closes = intervalsOn(addDays(day, -1)).map((i) => i.end.getTime() + CLOSING_GRACE_HOURS * 3_600_000);
    const firstOpen = intervalsOn(day)[0]?.start.getTime() ?? midnight(addDays(day, 1));
    return new Date(Math.min(Math.max(midnight(day), ...closes), firstOpen));
  };
  const days: BusinessDay[] = [];
  let start = startOf(from);
  for (let day = from; day <= to; day = addDays(day, 1)) {
    const end = startOf(addDays(day, 1));
    days.push({ day, from: start, to: end });
    start = end;
  }
  return days;
}

const dayPeriodSchema = z
  .object({ opensAt: z.iso.time({ precision: -1 }), closesAt: z.iso.time({ precision: -1 }) })
  .refine((p) => p.opensAt !== p.closesAt, { message: "opensAt and closesAt must differ", path: ["closesAt"] });

/** 一天内的时段：最多 4 段，不能重叠（含跨午夜）。空数组 = 全天休息。 */
export const dayPeriodsSchema = z
  .array(dayPeriodSchema)
  .max(4)
  .superRefine((periods, ctx) => {
    if (findOverlap(periods.map((p) => ({ ...p, weekday: 1 })))) ctx.addIssue({ code: "custom", message: "Overlapping periods" });
  });

/** 保存特殊日期时的输入校验：日期是真实存在的日历日、同一天不能出现两次。 */
export const specialDatesSchema = z
  .array(
    z.object({
      date: dateInput,
      periods: dayPeriodsSchema,
      note: textInput().trim().max(80).default(""),
    }),
  )
  .max(400)
  .superRefine((entries, ctx) => {
    const seen = new Set<string>();
    entries.forEach((e, i) => {
      if (seen.has(e.date)) ctx.addIssue({ code: "custom", path: [i, "date"], message: "Duplicate date" });
      seen.add(e.date);
    });
  });

/** 某个瞬间门店是否在营业（包括前一天跨午夜延续过来的时段）。 */
export function isOpenAt(periods: readonly WeeklyPeriod[], instant: Date, timeZone: string): boolean {
  const { isoWeekday, minutes } = zonedParts(instant, timeZone);
  const t = (isoWeekday - 1) * MINUTES_PER_DAY + minutes;
  return periods.some((p) => {
    const [s, e] = weekInterval(p);
    return (t >= s && t < e) || (t + MINUTES_PER_WEEK >= s && t + MINUTES_PER_WEEK < e);
  });
}
