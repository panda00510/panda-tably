import { and, asc, desc, eq, gte, inArray, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { listTables, type UnservedBatch } from "@/modules/branch-tables";
import { RECENT_SERVED_LIMIT, RECENT_SERVED_MINUTES, type KitchenState, type KitchenTicket } from "./kitchen-types";
import { orderBatches, orderLines, tableSessions } from "./schema";

// 出单列表（M4.5）：本店还在用餐的桌里，已送厨房但还没出的批次，最早的在前。
// 状态只有 submitted ↔ served，按批次整张出；标记 / 撤销都是单条 UPDATE，并发时数据库行锁决定谁先谁后。
// 范围一律按 branchId 限定（批次自己带 branch_id），别店的批次 id 一律当作不存在。
// 已关台（closed / cleared）的桌不出现在列表里：客人已走，厨房不该再为它出菜；批次仍留在库里，M4.6 结账照常读。

const brandBatches = eq(orderBatches.brandId, CURRENT_BRAND_ID);
const inBranch = (branchId: number) => and(brandBatches, eq(orderBatches.branchId, branchId));
const liveSession = eq(tableSessions.status, "open");

async function fetchTickets(branchId: number, where: SQL | undefined, order: SQL[], limit?: number): Promise<KitchenTicket[]> {
  const query = db
    .select({ batch: orderBatches, tableId: tableSessions.tableId })
    .from(orderBatches)
    .innerJoin(tableSessions, eq(tableSessions.id, orderBatches.sessionId))
    .where(and(inBranch(branchId), eq(tableSessions.branchId, branchId), liveSession, where))
    .orderBy(...order);
  const rows = await (limit ? query.limit(limit) : query);
  if (rows.length === 0) return [];
  const [lines, tables] = await Promise.all([
    db
      .select()
      .from(orderLines)
      .where(inArray(orderLines.batchId, rows.map((r) => r.batch.id)))
      .orderBy(asc(orderLines.id)),
    listTables(branchId, { includeArchived: true }),
  ]);
  const codes = new Map(tables.map((t) => [t.id, t.code]));
  return rows.map(({ batch, tableId }) => ({
    id: batch.id,
    seq: batch.seq,
    tableId,
    tableCode: codes.get(tableId) ?? String(tableId),
    createdAt: batch.createdAt.getTime(),
    servedAt: batch.servedAt?.getTime() ?? null,
    lines: lines
      .filter((l) => l.batchId === batch.id)
      .map((l) => ({ id: l.id, name: l.name, options: l.options, quantity: l.quantity, note: l.note })),
  }));
}

/** 待出的票（下单最早的在前）+ 最近 30 分钟刚出的票（刚出的在前，给撤销用）。 */
export async function listKitchenTickets(branchId: number, now = new Date()): Promise<KitchenState> {
  const since = new Date(now.getTime() - RECENT_SERVED_MINUTES * 60_000);
  const [open, served] = await Promise.all([
    fetchTickets(branchId, eq(orderBatches.status, "submitted"), [asc(orderBatches.createdAt), asc(orderBatches.id)]),
    fetchTickets(branchId, and(eq(orderBatches.status, "served"), gte(orderBatches.servedAt, since)), [desc(orderBatches.servedAt), desc(orderBatches.id)], RECENT_SERVED_LIMIT),
  ]);
  return { now: now.getTime(), open, served };
}

/**
 * 这桌还没出的批次（D16）：关台 / 结账前提醒「厨房还有 N 张单没出」。只看 submitted 的批次，按下单先后；
 * 不看会话状态（调用方就是在关这个会话），范围按 branchId 限定，别店的会话查不到任何东西。
 */
export async function listUnservedBatches(branchId: number, sessionId: number): Promise<UnservedBatch[]> {
  const batches = await db
    .select({ id: orderBatches.id, seq: orderBatches.seq, createdAt: orderBatches.createdAt })
    .from(orderBatches)
    .where(and(inBranch(branchId), eq(orderBatches.sessionId, sessionId), eq(orderBatches.status, "submitted")))
    .orderBy(asc(orderBatches.createdAt), asc(orderBatches.id));
  if (batches.length === 0) return [];
  const lines = await db
    .select({ batchId: orderLines.batchId, quantity: orderLines.quantity, name: orderLines.name })
    .from(orderLines)
    .where(inArray(orderLines.batchId, batches.map((b) => b.id)))
    .orderBy(asc(orderLines.id));
  return batches.map((b) => ({
    id: b.id,
    seq: b.seq,
    createdAt: b.createdAt.getTime(),
    lines: lines.filter((l) => l.batchId === b.id).map((l) => ({ quantity: l.quantity, name: l.name })),
  }));
}

export type KitchenOpResult = { ok: true; changed: boolean } | { ok: false; reason: "not_found" | "session_closed" };

/** 标记整张票已出。幂等：已经是已出（重复点、别的平板抢先）返回 changed = false；不是本店的批次 → not_found。 */
export async function markBatchServed(branchId: number, batchId: number, now = new Date()): Promise<KitchenOpResult> {
  const [done] = await db
    .update(orderBatches)
    .set({ status: "served", servedAt: now })
    .where(and(inBranch(branchId), eq(orderBatches.id, batchId), eq(orderBatches.status, "submitted")))
    .returning({ id: orderBatches.id });
  if (done) return { ok: true, changed: true };
  const [row] = await db.select({ id: orderBatches.id }).from(orderBatches).where(and(inBranch(branchId), eq(orderBatches.id, batchId)));
  return row ? { ok: true, changed: false } : { ok: false, reason: "not_found" };
}

/** 撤销「已出」，票回到待出。幂等；桌已关台的票撤销了也不会出现在列表里，所以拒绝（session_closed）。 */
export async function undoBatchServed(branchId: number, batchId: number): Promise<KitchenOpResult> {
  const [done] = await db
    .update(orderBatches)
    .set({ status: "submitted", servedAt: null })
    .where(
      and(
        inBranch(branchId),
        eq(orderBatches.id, batchId),
        eq(orderBatches.status, "served"),
        inArray(orderBatches.sessionId, db.select({ id: tableSessions.id }).from(tableSessions).where(liveSession)),
      ),
    )
    .returning({ id: orderBatches.id });
  if (done) return { ok: true, changed: true };
  const [row] = await db
    .select({ status: orderBatches.status, sessionStatus: tableSessions.status })
    .from(orderBatches)
    .innerJoin(tableSessions, eq(tableSessions.id, orderBatches.sessionId))
    .where(and(inBranch(branchId), eq(orderBatches.id, batchId)));
  if (!row) return { ok: false, reason: "not_found" };
  return row.status === "served" ? { ok: false, reason: "session_closed" } : { ok: true, changed: false };
}
