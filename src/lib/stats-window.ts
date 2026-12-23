import { sql, type SQL } from "drizzle-orm";
import { addDays, zonedToUtc } from "@/lib/time";

/**
 * 经营统计的「每店时间窗」（M5.2，ARCHITECTURE 第 30 节）。
 * 看板选的范围是门店本地日历日 [from, to]（含两端）；每家门店按自己的时区换成一个半开的 UTC 区间 [from, to)，
 * 各模块的聚合查询拿这一组窗口去 JOIN，并按「事件时刻在该店时区里的日期」分日。
 * 所以东京店的「12 月 17 日」是东京的 17 日，新加坡店的是新加坡的 17 日；品牌合计按日历日标签对齐，不是同一个 UTC 瞬间。
 */
export type BranchWindow = { branchId: number; timeZone: string; from: Date; to: Date };

/** 日历日范围（含两端）→ 某个时区下的半开 UTC 区间。 */
export function windowFor(branchId: number, timeZone: string, fromDate: string, toDate: string): BranchWindow {
  return { branchId, timeZone, from: zonedToUtc(fromDate, 0, timeZone), to: zonedToUtc(addDays(toDate, 1), 0, timeZone) };
}

/**
 * `(VALUES …) AS w(branch_id, tz, from_at, to_at)`，各模块在原生 SQL 里 `JOIN` 它。
 * 没有门店时返回「永远查不到行」的空表，调用方不用特判。
 */
export function windowsTable(windows: BranchWindow[]): SQL {
  if (windows.length === 0) {
    return sql`(SELECT NULL::int AS branch_id, NULL::text AS tz, NULL::timestamptz AS from_at, NULL::timestamptz AS to_at WHERE false) AS w`;
  }
  const rows = windows.map(
    (w) => sql`(${w.branchId}::int, ${w.timeZone}::text, ${w.from.toISOString()}::timestamptz, ${w.to.toISOString()}::timestamptz)`,
  );
  return sql`(VALUES ${sql.join(rows, sql`, `)}) AS w(branch_id, tz, from_at, to_at)`;
}

/**
 * 所有窗口的总上下界，和 JOIN 条件一起放进 WHERE。结果不变（JOIN 出来的行本来就在里面），只是让 Postgres 事先知道
 * 要读哪一段：只靠 VALUES 表里的边界它估不出行数，7 天的看板也会把整张历史表扫一遍。
 */
export function withinWindows(instant: SQL, windows: BranchWindow[]): SQL {
  if (windows.length === 0) return sql`true`;
  const from = new Date(Math.min(...windows.map((w) => w.from.getTime())));
  const to = new Date(Math.max(...windows.map((w) => w.to.getTime())));
  return sql`${instant} >= ${from.toISOString()}::timestamptz AND ${instant} < ${to.toISOString()}::timestamptz`;
}

/** 事件时刻在该窗口门店时区里的日期，文本 "YYYY-MM-DD"。 */
export const localDay = (instant: SQL | { getSQL(): SQL }): SQL => sql`to_char(${instant} AT TIME ZONE w.tz, 'YYYY-MM-DD')`;
