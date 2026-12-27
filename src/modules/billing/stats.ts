import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { localDay, windowsTable, withinWindows, type BranchWindow } from "@/lib/stats-window";
import type { Executor } from "@/modules/branch-tables";
import { bills } from "./schema";

/*
 * 营业额统计（M5.2，ARCHITECTURE 第 30 节）。只算已付账单（status = paid），按付款时刻 paid_at 归日（门店本地日历日）。
 * 金额合计转 float8：超过 int4 不报错，驱动给的是数字（bigint / numeric 会给字符串）。
 * 窗口由调用方（app 层）按每店时区给出，见 lib/stats-window.ts。没有数据的日子不返回行，由调用方补零。
 */

export type DailyRevenue = {
  branchId: number;
  /** 门店本地日历日，"YYYY-MM-DD"。 */
  day: string;
  /** 已付账单张数（一桌一张）。 */
  bills: number;
  /** 菜品小计（不含服务费 / 税，分）。 */
  subtotalCents: number;
  /** 实收合计（含服务费和税，分）。 */
  totalCents: number;
};

/** 各店各日已付账单的小计与实收。走 (branch_id, paid_at) 部分索引，一条 GROUP BY。 */
export async function getRevenueByBranchDay(windows: BranchWindow[], exec: Executor = db): Promise<DailyRevenue[]> {
  const { rows } = await exec.execute<DailyRevenue>(sql`
    SELECT b.branch_id AS "branchId", ${localDay(sql`b.paid_at`)} AS day, count(*)::int AS bills,
           sum(b.subtotal_cents)::float8 AS "subtotalCents", sum(b.total_cents)::float8 AS "totalCents"
    FROM ${bills} b
    JOIN ${windowsTable(windows)} ON w.branch_id = b.branch_id AND b.paid_at >= w.from_at AND b.paid_at < w.to_at
    WHERE b.status = 'paid' AND b.brand_id = ${CURRENT_BRAND_ID} AND ${withinWindows(sql`b.paid_at`, windows)}
    GROUP BY 1, 2
    ORDER BY 1, 2`);
  return rows;
}

export type ChargeTotal = { branchId: number; name: string; amountCents: number };

/**
 * 各店已付账单里每一项费用（Service Charge、GST……）的合计。费用名是门店税费规则里的名字（可配置），所以按名字分组，不硬编码「GST」。
 * 展开账单快照 jsonb 里的 charges，同一范围内规则改过名会分成两项，这是快照语义的必然结果。
 */
export async function getChargeTotalsByBranch(windows: BranchWindow[], exec: Executor = db): Promise<ChargeTotal[]> {
  const { rows } = await exec.execute<ChargeTotal>(sql`
    SELECT b.branch_id AS "branchId", c ->> 'name' AS name, sum((c ->> 'amountCents')::bigint)::float8 AS "amountCents"
    FROM ${bills} b
    JOIN ${windowsTable(windows)} ON w.branch_id = b.branch_id AND b.paid_at >= w.from_at AND b.paid_at < w.to_at
    CROSS JOIN LATERAL jsonb_array_elements(b.charges) AS c
    WHERE b.status = 'paid' AND b.brand_id = ${CURRENT_BRAND_ID} AND ${withinWindows(sql`b.paid_at`, windows)}
    GROUP BY 1, 2
    ORDER BY 1, 2`);
  return rows;
}

/** 时间窗里付过款的会话（菜品销量按它们的订单算）。 */
export async function getPaidSessionIds(windows: BranchWindow[]): Promise<number[]> {
  const { rows } = await db.execute<{ id: number }>(sql`
    SELECT b.session_id AS id
    FROM ${bills} b
    JOIN ${windowsTable(windows)} ON w.branch_id = b.branch_id AND b.paid_at >= w.from_at AND b.paid_at < w.to_at
    WHERE b.status = 'paid' AND b.brand_id = ${CURRENT_BRAND_ID} AND ${withinWindows(sql`b.paid_at`, windows)}`);
  return rows.map((r) => r.id);
}

/** 一批会话的实收（已付账单的合计，含服务费和税，分）。没有已付账单的会话不在结果里。给会员历史用。 */
export async function getPaidTotalsBySessions(sessionIds: number[]): Promise<Map<number, number>> {
  if (sessionIds.length === 0) return new Map();
  const rows = await db
    .select({ sessionId: bills.sessionId, totalCents: bills.totalCents })
    .from(bills)
    .where(and(eq(bills.brandId, CURRENT_BRAND_ID), eq(bills.status, "paid"), inArray(bills.sessionId, sessionIds)));
  return new Map(rows.map((r) => [r.sessionId, r.totalCents]));
}
