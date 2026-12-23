import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { localDay, windowsTable, withinWindows, type BranchWindow } from "@/lib/stats-window";
import { tableSessions } from "./schema";

/*
 * 桌台会话统计（M5.2，ARCHITECTURE 第 30 节）。一个会话 = 一桌客人（开台到清台），按开台时刻 opened_at 归日（门店本地日历日）。
 * 翻台、到店人数都由它算；预订是否到店看 reservation 的统计，这里包含没有预订的散客。
 */

export type DailySessions = {
  branchId: number;
  /** 门店本地日历日，"YYYY-MM-DD"。 */
  day: string;
  /** 开台数（含还在用餐的）。 */
  sessions: number;
  /** 已填人数的会话的人数合计。 */
  covers: number;
  /** 没填人数的会话数（人数是选填）。 */
  noParty: number;
  /** 已结束（不再用餐中）的会话里，已填人数的人数合计：和已付账单对得上的口径，给人均消费用。 */
  settledCovers: number;
  /** 已结束的会话里没填人数的个数。 */
  settledNoParty: number;
};

/** 各店各日开台数与到店人数，走 (branch_id, opened_at) 索引，一条 GROUP BY。 */
export async function getSessionStatsByBranchDay(windows: BranchWindow[]): Promise<DailySessions[]> {
  const { rows } = await db.execute<DailySessions>(sql`
    SELECT s.branch_id AS "branchId", ${localDay(sql`s.opened_at`)} AS day,
           count(*)::int AS sessions,
           coalesce(sum(s.party_size), 0)::int AS covers,
           (count(*) FILTER (WHERE s.party_size IS NULL))::int AS "noParty",
           coalesce(sum(s.party_size) FILTER (WHERE s.status <> 'open'), 0)::int AS "settledCovers",
           (count(*) FILTER (WHERE s.status <> 'open' AND s.party_size IS NULL))::int AS "settledNoParty"
    FROM ${tableSessions} s
    JOIN ${windowsTable(windows)} ON w.branch_id = s.branch_id AND s.opened_at >= w.from_at AND s.opened_at < w.to_at
    WHERE s.brand_id = ${CURRENT_BRAND_ID} AND ${withinWindows(sql`s.opened_at`, windows)}
    GROUP BY 1, 2
    ORDER BY 1, 2`);
  return rows;
}
