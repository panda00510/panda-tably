import { and, asc, eq, gte, lt, sql } from "drizzle-orm";
import type { LocalizedText } from "@/i18n/localized-text";
import { db } from "@/lib/db";
import type { Executor } from "@/modules/branch-tables";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { localDay, windowsTable, withinWindows, type BranchWindow } from "@/lib/stats-window";
import type { CancelReason } from "./cancel-types";
import { orderBatches, orderLineCancellations, orderLines, tableSessions } from "./schema";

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

export type CancelledDish = {
  id: number;
  cancelledAt: Date;
  tableId: number;
  name: LocalizedText;
  quantity: number;
  /** 退掉部分的菜品金额（不含费用，分）。 */
  valueCents: number;
  reason: CancelReason;
  note: string | null;
  served: boolean;
  cancelledBy: number | null;
};

/** 本店这段时间里的退菜记录（日结用），按时间先后。 */
export async function listCancellations(branchId: number, from: Date, to: Date, exec: Executor = db): Promise<CancelledDish[]> {
  const c = orderLineCancellations;
  return exec
    .select({
      id: c.id,
      cancelledAt: c.cancelledAt,
      tableId: tableSessions.tableId,
      name: orderLines.name,
      quantity: c.quantity,
      valueCents: sql<number>`${c.quantity} * ${orderLines.unitPriceCents}`,
      reason: c.reason,
      note: c.note,
      served: c.served,
      cancelledBy: c.cancelledBy,
    })
    .from(c)
    .innerJoin(orderLines, eq(orderLines.id, c.lineId))
    .innerJoin(orderBatches, eq(orderBatches.id, orderLines.batchId))
    .innerJoin(tableSessions, eq(tableSessions.id, orderBatches.sessionId))
    .where(and(eq(c.brandId, CURRENT_BRAND_ID), eq(c.branchId, branchId), gte(c.cancelledAt, from), lt(c.cancelledAt, to)))
    .orderBy(asc(c.cancelledAt), asc(c.id));
}

/** 本店这段时间里关掉的桌（会话 id）。 */
export async function listClosedSessionIds(branchId: number, from: Date, to: Date, exec: Executor = db): Promise<number[]> {
  const rows = await exec
    .select({ id: tableSessions.id })
    .from(tableSessions)
    .where(and(eq(tableSessions.brandId, CURRENT_BRAND_ID), eq(tableSessions.branchId, branchId), gte(tableSessions.closedAt, from), lt(tableSessions.closedAt, to)));
  return rows.map((r) => r.id);
}

export type DishSales = { itemId: number; name: LocalizedText; quantity: number; revenueCents: number };

/**
 * 这批会话里每道菜卖了几份、多少钱（不含费用）。按菜品 id 合并：不同选项、改过名、归档了的都算同一道，名字取最近一次下单时的。
 * 退掉的份数不算。调用方传已付账单的会话。卖得多的排前面。
 */
export async function getDishSales(sessionIds: number[]): Promise<DishSales[]> {
  if (sessionIds.length === 0) return [];
  // 整批 id 当一个数组参数传：逐个传会超过一条语句的参数上限。
  // 先按行算退了几份、再按菜合计。不要改成逐行子查询：那样每一行都查一次退菜表，30 天就是十几万次。
  const { rows } = await db.execute<{ itemId: number; name: LocalizedText; quantity: number; revenueCents: string }>(sql`
    SELECT item_id AS "itemId", (array_agg(name ORDER BY id DESC))[1] AS name,
           sum(quantity - cancelled)::int AS quantity, sum((quantity - cancelled) * unit_price_cents)::bigint AS "revenueCents"
    FROM (
      SELECT l.id, l.item_id, l.name, l.quantity, l.unit_price_cents, coalesce(sum(c.quantity), 0)::int AS cancelled
      FROM ${orderBatches} b
      JOIN ${orderLines} l ON l.batch_id = b.id
      LEFT JOIN ${orderLineCancellations} c ON c.line_id = l.id
      WHERE b.session_id = ANY(${sql.param(sessionIds)}::int[])
      GROUP BY l.id
    ) per_line
    GROUP BY item_id
    HAVING sum(quantity - cancelled) > 0
    ORDER BY quantity DESC, "revenueCents" DESC, item_id`);
  return rows.map((r) => ({ ...r, revenueCents: Number(r.revenueCents) }));
}
