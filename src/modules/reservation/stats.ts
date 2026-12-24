import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { localDay, windowsTable, withinWindows, type BranchWindow } from "@/lib/stats-window";
import { reservations } from "./schema";

/*
 * 订座统计（M5.2，ARCHITECTURE 第 30 节）。按预订开始时刻 start_at 归日（门店本地日历日，和分店预订列表同一口径）。
 * 比率不在这里算（避免各层各算各的）：返回计数，app 层用 noShowRate / cancelRate 算。
 */

export type DailyBookings = {
  branchId: number;
  /** 门店本地日历日，"YYYY-MM-DD"。 */
  day: string;
  /** 全部预订（含取消、未到店）。 */
  bookings: number;
  /** 已入座或已用餐结束（到店）。 */
  arrivals: number;
  noShows: number;
  cancelled: number;
  /** 取消以外的预订的人数合计（预计到店人数）。 */
  bookedCovers: number;
  /** 到店的预订的人数合计。 */
  arrivedCovers: number;
  /** 开始时间已过、却还是「已确认」的预订：员工忘了标到店 / 未到店，会让 no-show 率偏低。 */
  overdue: number;
};

export async function getBookingStatsByBranchDay(windows: BranchWindow[], now = new Date()): Promise<DailyBookings[]> {
  const { rows } = await db.execute<DailyBookings>(sql`
    SELECT r.branch_id AS "branchId", ${localDay(sql`r.start_at`)} AS day,
           count(*)::int AS bookings,
           (count(*) FILTER (WHERE r.status IN ('seated', 'completed')))::int AS arrivals,
           (count(*) FILTER (WHERE r.status = 'no_show'))::int AS "noShows",
           (count(*) FILTER (WHERE r.status = 'cancelled'))::int AS cancelled,
           coalesce(sum(r.party_size) FILTER (WHERE r.status <> 'cancelled'), 0)::int AS "bookedCovers",
           coalesce(sum(r.party_size) FILTER (WHERE r.status IN ('seated', 'completed')), 0)::int AS "arrivedCovers",
           (count(*) FILTER (WHERE r.status = 'confirmed' AND r.start_at < ${now.toISOString()}::timestamptz))::int AS overdue
    FROM ${reservations} r
    JOIN ${windowsTable(windows)} ON w.branch_id = r.branch_id AND r.start_at >= w.from_at AND r.start_at < w.to_at
    WHERE r.brand_id = ${CURRENT_BRAND_ID} AND ${withinWindows(sql`r.start_at`, windows)}
    GROUP BY 1, 2
    ORDER BY 1, 2`);
  return rows;
}
