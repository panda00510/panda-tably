import { sql, type SQL } from "drizzle-orm";
import { addDays, zonedToUtc } from "@/lib/time";

/**
 * 经营统计的「每店时间窗」（M5.2，ARCHITECTURE 第 30 节）。
 * 看板选的范围是门店本地日历日 [from, to]（含两端）；每家门店按自己的时区换成一个半开的 UTC 区间 [from, to)，
 * 各模块的聚合查询拿这一组窗口去 JOIN，并按「事件时刻在该店时区里的日期」分日。
 * 所以东京店的「12 月 17 日」是东京的 17 日，新加坡店的是新加坡的 17 日；品牌合计按日历日标签对齐，不是同一个 UTC 瞬间。
 */
/** day 给了就按它归日（一个窗口 = 一个营业日，看板和日结这么用）；没给按事件时刻在该时区的日历日。 */
export type BranchWindow = { branchId: number; timeZone: string; from: Date; to: Date; day?: string };

/** 日历日范围（含两端）→ 某个时区下的半开 UTC 区间。 */
export function windowFor(branchId: number, timeZone: string, fromDate: string, toDate: string): BranchWindow {
  return { branchId, timeZone, from: zonedToUtc(fromDate, 0, timeZone), to: zonedToUtc(addDays(toDate, 1), 0, timeZone) };
}

/**
 * `unnest(…) AS w(branch_id, tz, from_at, to_at, day)`，各模块在原生 SQL 里 `JOIN` 它。没有门店时就是空表。
 * 每列一个数组参数：看板是一店一天一个窗口，逐个值传会超过一条语句的参数上限（门店 × 天数 × 5）。
 */
export function windowsTable(windows: BranchWindow[]): SQL {
  const column = <T>(pick: (w: BranchWindow) => T) => sql.param(windows.map(pick));
  return sql`unnest(
    ${column((w) => w.branchId)}::int[], ${column((w) => w.timeZone)}::text[],
    ${column((w) => w.from.toISOString())}::timestamptz[], ${column((w) => w.to.toISOString())}::timestamptz[], ${column((w) => w.day ?? null)}::text[]
  ) AS w(branch_id, tz, from_at, to_at, day)`;
}

/**
 * 所有窗口的总上下界，和 JOIN 条件一起放进 WHERE。结果不变（JOIN 出来的行本来就在某个窗口里），只是让 Postgres 事先知道
 * 要读哪一段：边界只在 unnest 出来的表里时它估不出行数，7 天的看板也会把整张历史表扫一遍。
 * 窗口可以有几万个（一店一天一个），所以不能用 Math.min(...数组)。
 */
export function withinWindows(instant: SQL, windows: BranchWindow[]): SQL {
  if (windows.length === 0) return sql`true`;
  const from = windows.reduce((t, w) => (w.from < t ? w.from : t), windows[0]!.from);
  const to = windows.reduce((t, w) => (w.to > t ? w.to : t), windows[0]!.to);
  return sql`${instant} >= ${from.toISOString()}::timestamptz AND ${instant} < ${to.toISOString()}::timestamptz`;
}

/** 事件归哪一天："YYYY-MM-DD"。窗口带营业日就是它，否则是事件时刻在该门店时区里的日期。 */
export const localDay = (instant: SQL | { getSQL(): SQL }): SQL => sql`coalesce(w.day, to_char(${instant} AT TIME ZONE w.tz, 'YYYY-MM-DD'))`;
