import { and, asc, count, desc, eq, gte, inArray, isNull, lte, max, not, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { listTables, type Executor, type UnservedBatch } from "@/modules/branch-tables";
import { RECENT_SERVED_LIMIT, RECENT_SERVED_MINUTES, type KitchenState, type KitchenTicket } from "./kitchen-types";
import { stillOrdered, withCancellations } from "./lines";
import { orderBatches, orderLineCancellations, orderLines, tableSessions } from "./schema";
import { lockSession } from "./service";

// 出单列表（M4.5 + 按菜出单 D32）：本店还在用餐的桌里，已送厨房但还没出齐的批次，最早的在前。
// 「出没出」记在订单行上（order_lines.served_at）；批次的 status / served_at 由各行推导（全部出了才是 served），
// 每次改动都在同一个事务里重算。所有改动先锁会话行（和开关台、结账、下单同一把锁），所以两个人点同一道菜、
// 「出一道」撞上「整单出」、撤销撞上关台都是串行的。操作都是「设成已出 / 未出」而不是翻转，重试不会反向。
// 范围一律按 branchId 限定（批次自己带 branch_id），别店的批次 / 订单行一律当作不存在。
// 退菜（D34）：行的份数按剩余算；没出的菜被退了，票留在待出里直到厨房点「知道了」，不会悄悄消失。
// 已关台（closed / cleared）的桌不出现在列表里：客人已走，厨房不该再为它出菜；批次仍留在库里，M4.6 结账照常读。
// 例外：刚退掉、厨房还没点「知道了」的菜，关了台也留 RECENT_SERVED_MINUTES 分钟（只剩退菜提示），不然厨房还在做却没人告诉它。

const brandBatches = eq(orderBatches.brandId, CURRENT_BRAND_ID);
const inBranch = (branchId: number) => and(brandBatches, eq(orderBatches.branchId, branchId));
const liveSession = eq(tableSessions.status, "open");

async function fetchTickets(branchId: number, where: SQL | undefined, order: SQL[], limit?: number): Promise<KitchenTicket[]> {
  const query = db
    .select({ batch: orderBatches, tableId: tableSessions.tableId, sessionStatus: tableSessions.status })
    .from(orderBatches)
    .innerJoin(tableSessions, eq(tableSessions.id, orderBatches.sessionId))
    .where(and(inBranch(branchId), eq(tableSessions.branchId, branchId), where))
    .orderBy(...order);
  const rows = await (limit ? query.limit(limit) : query);
  if (rows.length === 0) return [];
  const [lines, tables] = await Promise.all([
    db
      .select()
      .from(orderLines)
      .where(inArray(orderLines.batchId, rows.map((r) => r.batch.id)))
      .orderBy(asc(orderLines.id))
      .then((found) => withCancellations(found, db)),
    listTables(branchId, { includeArchived: true }),
  ]);
  const codes = new Map(tables.map((t) => [t.id, t.code]));
  return rows.map(({ batch, tableId, sessionStatus }) => ({
    id: batch.id,
    seq: batch.seq,
    tableId,
    tableCode: codes.get(tableId) ?? String(tableId),
    createdAt: batch.createdAt.getTime(),
    servedAt: batch.servedAt?.getTime() ?? null,
    lines: lines
      .filter((l) => l.batchId === batch.id)
      .map((l) => {
        // 厨房还没点「知道了」的退菜（只算退的时候还没出的）。
        const unseen = l.cancellations.filter((c) => !c.served && c.acknowledgedAt === null);
        const last = unseen.at(-1);
        return {
          id: l.id,
          name: l.name,
          options: l.options,
          quantity: l.remaining,
          cancelled: l.cancelled,
          unseen: last ? { id: last.id, quantity: unseen.reduce((n, c) => n + c.quantity, 0), reason: last.reason, note: last.note } : null,
          note: l.note,
          servedAt: l.servedAt?.getTime() ?? null,
        };
      })
      // 已关台：没有要做的菜了，只留退菜提示。
      .flatMap((l) => (sessionStatus === "open" ? [l] : l.unseen ? [{ ...l, quantity: 0, cancelled: l.unseen.quantity }] : [])),
  }));
}

/** 这个批次里有没有厨房还没看到的退菜（已关台的只算 since 之后退的）。 */
const hasUnseenCancel = (since: Date) =>
  sql`exists (select 1 from order_line_cancellations c join order_lines l on l.id = c.line_id where l.batch_id = order_batches.id and c.acknowledged_at is null and not c.served and (table_sessions.status = 'open' or c.cancelled_at >= ${since.toISOString()}))`;
/** 至少出过一道菜：整批退光的票不进「最近已出」。 */
const hasServedLine = sql`exists (select 1 from order_lines l where l.batch_id = order_batches.id and l.served_at is not null)`;
/**
 * 待出的票只可能是两类批次：开着的桌的，或 since 之后刚退过菜的。单是下面那个「状态 或 退菜」的条件，
 * 数据库只能把本店历史上的全部批次读一遍（一年几万张）；先按这两类收窄，读的量只和现场有关。只收窄，不改结果。
 */
const mayBeOpenTicket = (branchId: number, since: Date) =>
  or(
    sql`${orderBatches.sessionId} = any(array(select s.id from table_sessions s where s.branch_id = ${branchId} and s.status = 'open'))`,
    sql`${orderBatches.id} = any(array(select l.batch_id from order_line_cancellations c join order_lines l on l.id = c.line_id where c.branch_id = ${branchId} and c.cancelled_at >= ${since.toISOString()}))`,
  );

/** 待出的票（下单最早的在前，里面可能有已出的菜）+ 最近 30 分钟刚出齐的票（刚出的在前，给撤销用）。 */
export async function listKitchenTickets(branchId: number, now = new Date()): Promise<KitchenState> {
  const since = new Date(now.getTime() - RECENT_SERVED_MINUTES * 60_000);
  const [open, served] = await Promise.all([
    fetchTickets(
      branchId,
      and(mayBeOpenTicket(branchId, since), or(and(liveSession, eq(orderBatches.status, "submitted")), hasUnseenCancel(since))),
      [asc(orderBatches.createdAt), asc(orderBatches.id)],
    ),
    fetchTickets(
      branchId,
      and(liveSession, eq(orderBatches.status, "served"), gte(orderBatches.servedAt, since), hasServedLine, not(hasUnseenCancel(since))),
      [desc(orderBatches.servedAt), desc(orderBatches.id)],
      RECENT_SERVED_LIMIT,
    ),
  ]);
  return { now: now.getTime(), open, served };
}

/**
 * 这桌还没出的菜（D16）：关台 / 结账前提醒「厨房还有单没出」。按订单行的出单状态算，只列还没出的行，按下单先后；
 * 不看会话状态（调用方就是在关这个会话），范围按 branchId 限定，别店的会话查不到任何东西。
 */
export async function listUnservedBatches(branchId: number, sessionId: number): Promise<UnservedBatch[]> {
  const found = await db
    .select({ id: orderLines.id, batchId: orderBatches.id, seq: orderBatches.seq, createdAt: orderBatches.createdAt, quantity: orderLines.quantity, name: orderLines.name })
    .from(orderLines)
    .innerJoin(orderBatches, eq(orderBatches.id, orderLines.batchId))
    .where(and(inBranch(branchId), eq(orderBatches.sessionId, sessionId), isNull(orderLines.servedAt), stillOrdered))
    .orderBy(asc(orderBatches.createdAt), asc(orderBatches.id), asc(orderLines.id));
  const rows = await withCancellations(found, db);
  const batches = new Map<number, UnservedBatch>();
  for (const { batchId: id, seq, createdAt, remaining, name } of rows) {
    const batch = batches.get(id) ?? { id, seq, createdAt: createdAt.getTime(), lines: [] };
    batch.lines.push({ quantity: remaining, name });
    batches.set(id, batch);
  }
  return [...batches.values()];
}

/** changed：这次调用是否真的改了状态（重复点、重试、别的平板抢先点了，都是 false）。 */
export type KitchenOpResult = { ok: true; changed: boolean } | { ok: false; reason: "not_found" | "session_closed" | "cancelled" };

const UNCHANGED = { ok: true, changed: false } as const;
const CHANGED = { ok: true, changed: true } as const;
const NOT_FOUND = { ok: false, reason: "not_found" } as const;
const SESSION_CLOSED = { ok: false, reason: "session_closed" } as const;
const CANCELLED = { ok: false, reason: "cancelled" } as const;

type Batch = typeof orderBatches.$inferSelect;

/** 在事务里锁住批次所属的会话，再读批次（拿到的一定是别人提交后的最新状态）。 */
async function withBatch(branchId: number, batchId: number, run: (tx: Executor, batch: Batch, sessionOpen: boolean) => Promise<KitchenOpResult>): Promise<KitchenOpResult> {
  return db.transaction(async (tx) => {
    const where = and(inBranch(branchId), eq(orderBatches.id, batchId));
    const [found] = await tx.select({ sessionId: orderBatches.sessionId }).from(orderBatches).where(where);
    if (!found) return NOT_FOUND;
    const session = await lockSession(tx, branchId, found.sessionId);
    const [batch] = await tx.select().from(orderBatches).where(where);
    return batch ? run(tx, batch, session.status === "open") : NOT_FOUND;
  });
}

/**
 * 批次状态由各行推导：没有「还要出」的行（没出且没退光）= 已出。时间取最后一次出菜的时刻，
 * 这样靠退菜收尾的票，「撤销」撤回的仍是最后那次出菜；一道没出过（整批退光）就记现在。
 */
export async function syncBatch(tx: Executor, batch: Batch, now: Date) {
  const [left] = await tx.select({ n: count() }).from(orderLines).where(and(eq(orderLines.batchId, batch.id), isNull(orderLines.servedAt), stillOrdered));
  const status = left!.n === 0 ? "served" : "submitted";
  if (status === batch.status) return;
  const [last] = status === "served" ? await tx.select({ at: max(orderLines.servedAt) }).from(orderLines).where(eq(orderLines.batchId, batch.id)) : [];
  await tx.update(orderBatches).set({ status, servedAt: status === "served" ? (last?.at ?? now) : null }).where(eq(orderBatches.id, batch.id));
}

/** 整张票一键出：还没出的行一起标记。幂等；已关台拒绝（客人已走，不应再出菜）；不是本店的批次 → not_found。 */
export function markBatchServed(branchId: number, batchId: number, now = new Date()): Promise<KitchenOpResult> {
  return withBatch(branchId, batchId, async (tx, batch, sessionOpen) => {
    if (batch.status === "served") return UNCHANGED;
    if (!sessionOpen) return SESSION_CLOSED;
    await tx.update(orderLines).set({ servedAt: now }).where(and(eq(orderLines.batchId, batch.id), isNull(orderLines.servedAt), stillOrdered));
    await syncBatch(tx, batch, now);
    return CHANGED;
  });
}

/**
 * 撤销整张票的「已出」：只撤回让它出齐的那一次操作（整单键点的 = 那次标记的所有行；逐道点的 = 最后一道），
 * 之前已经单独出过的菜保持已出。幂等；桌已关台的票撤销了也不会出现在列表里，所以拒绝（session_closed）。
 */
export function undoBatchServed(branchId: number, batchId: number): Promise<KitchenOpResult> {
  return withBatch(branchId, batchId, async (tx, batch, sessionOpen) => {
    if (batch.status !== "served") return UNCHANGED;
    if (!sessionOpen) return SESSION_CLOSED;
    // 只在还有剩余份数的行里找最后一次出菜：最后出的那道整行退掉后，撤它不会让票回到待出。
    const undone = await tx
      .update(orderLines)
      .set({ servedAt: null })
      .where(
        and(
          eq(orderLines.batchId, batch.id),
          stillOrdered,
          eq(orderLines.servedAt, sql`(select max(order_lines.served_at) from order_lines where order_lines.batch_id = ${batch.id} and ${stillOrdered})`),
        ),
      )
      .returning({ id: orderLines.id });
    if (undone.length === 0) return UNCHANGED; // 出过的菜全退光了，没有可撤的
    await syncBatch(tx, batch, new Date());
    return CHANGED;
  });
}

async function batchOfLine(lineId: number) {
  const [row] = await db.select({ batchId: orderLines.batchId }).from(orderLines).where(eq(orderLines.id, lineId));
  return row?.batchId ?? 0;
}

/** 出一道菜（D32）。幂等；已关台拒绝；最后一道出了，整张票随之变为已出。 */
export async function markLineServed(branchId: number, lineId: number, now = new Date()): Promise<KitchenOpResult> {
  return withBatch(branchId, await batchOfLine(lineId), async (tx, batch, sessionOpen) => {
    if (!sessionOpen) {
      const [line] = await tx.select({ servedAt: orderLines.servedAt }).from(orderLines).where(eq(orderLines.id, lineId));
      return line?.servedAt ? UNCHANGED : SESSION_CLOSED;
    }
    const done = await tx
      .update(orderLines)
      .set({ servedAt: now })
      .where(and(eq(orderLines.id, lineId), isNull(orderLines.servedAt), stillOrdered))
      .returning({ id: orderLines.id });
    if (done.length === 0) {
      // 已经出过 = 重复点；没出过却改不动 = 刚被退光了，要告诉厨房别做。
      const [line] = await tx.select({ servedAt: orderLines.servedAt }).from(orderLines).where(eq(orderLines.id, lineId));
      return line && !line.servedAt ? CANCELLED : UNCHANGED;
    }
    await syncBatch(tx, batch, now);
    return CHANGED;
  });
}

/**
 * 厨房看到了这道菜的退菜（「知道了」）。只确认到 upTo（屏幕上显示的最后一条）：点的同时又退了一份，那一份照样要提示。
 * 幂等；别店的行当作不存在。
 */
export async function acknowledgeCancellations(branchId: number, lineId: number, upTo: number, now = new Date()): Promise<KitchenOpResult> {
  const [mine] = await db
    .select({ id: orderLines.id })
    .from(orderLines)
    .innerJoin(orderBatches, eq(orderBatches.id, orderLines.batchId))
    .where(and(inBranch(branchId), eq(orderLines.id, lineId)));
  if (!mine) return NOT_FOUND;
  const done = await db
    .update(orderLineCancellations)
    .set({ acknowledgedAt: now })
    .where(
      and(
        eq(orderLineCancellations.brandId, CURRENT_BRAND_ID),
        eq(orderLineCancellations.branchId, branchId),
        eq(orderLineCancellations.lineId, lineId),
        lte(orderLineCancellations.id, upTo),
        eq(orderLineCancellations.served, false),
        isNull(orderLineCancellations.acknowledgedAt),
      ),
    )
    .returning({ id: orderLineCancellations.id });
  return { ok: true, changed: done.length > 0 };
}

/** 撤销一道菜的「已出」，票回到待出。幂等；桌已关台时拒绝。 */
export async function undoLineServed(branchId: number, lineId: number): Promise<KitchenOpResult> {
  return withBatch(branchId, await batchOfLine(lineId), async (tx, batch, sessionOpen) => {
    const [line] = await tx.select({ servedAt: orderLines.servedAt }).from(orderLines).where(eq(orderLines.id, lineId));
    if (!line?.servedAt) return UNCHANGED;
    if (!sessionOpen) return SESSION_CLOSED;
    await tx.update(orderLines).set({ servedAt: null }).where(eq(orderLines.id, lineId));
    await syncBatch(tx, batch, new Date());
    return CHANGED;
  });
}
