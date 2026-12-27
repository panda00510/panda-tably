import { and, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { dbId } from "@/lib/input";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { isUniqueViolation } from "@/lib/db/errors";
import {
  createBlock,
  lockTable,
  deriveFloor,
  EXTEND_MINUTES,
  extendBlockEnd,
  getBlock,
  getTable,
  listAreas,
  listBlocks,
  listTables,
  MAX_BLOCK_MS,
  MIN_MOVE_MS,
  releaseBlock,
  setTableActive,
  TableHasLiveSessionError,
  TableNotFoundError,
  TableSlotTakenError,
  type Executor,
  type Floor,
} from "@/modules/branch-tables";
import { listFloorRequests } from "./requests";
import { serviceRequests, tableSessions, type SessionStatus } from "./schema";

export type TableSession = typeof tableSessions.$inferSelect;

const brandSessions = eq(tableSessions.brandId, CURRENT_BRAND_ID);
const inBranch = (branchId: number) => and(brandSessions, eq(tableSessions.branchId, branchId));
const DAY_MS = 24 * 60 * 60 * 1000;

/** 这张桌已经有活着的会话：还在用餐（dining），或已关台但没清台（cleaning）。 */
export class TableInUseError extends Error {
  constructor(
    readonly tableId: number,
    readonly state: "dining" | "cleaning",
  ) {
    super(`Table ${tableId} is already in use (${state})`);
  }
}
/** 这张桌在要占用的时段里有别的占用（通常是预订）。startsAt：冲突占用的开始时间，界面据此提示「几点有订座」。 */
export class TableBookedError extends Error {
  constructor(
    readonly tableId: number,
    readonly startsAt: Date | null,
  ) {
    super(`Table ${tableId} is booked for that time`);
  }
}
/** 延长后这次占用会超过上限（24 小时）：只能关台后重新开台。 */
export class StayTooLongError extends Error {
  constructor(readonly tableId: number) {
    super(`Table ${tableId} can't be extended past the maximum stay`);
  }
}
export class SessionNotFoundError extends Error {
  constructor(id: number) {
    super(`Table session ${id} not found`);
  }
}
/** 会话当前的状态不允许这个操作（例如还在用餐就要清台）。 */
export class SessionStateError extends Error {
  constructor(
    id: number,
    readonly status: SessionStatus,
  ) {
    super(`Table session ${id} is ${status}`);
  }
}

/** 入座要采用的占用不可用：不存在、不是本店的预订占用、已释放，或不在这张桌上。 */
export class BlockNotUsableError extends Error {
  constructor(id: number) {
    super(`Block ${id} cannot be used to open this table`);
  }
}

export const openTableInput = z.object({
  tableId: dbId,
  /**
   * 预订入座：采用预订已有的占用，不再新建 walk-in 占用（否则会和预订自己的占用冲突）。
   * 给了它，durationMinutes 不起作用；占用必须是本店这张桌上仍有效的预订占用。
   */
  blockId: dbId.optional(),
  partySize: z.int().min(1).max(100).nullable().default(null),
  // walk-in 开台占桌多久；和预订共用同一个排他约束，所以和后面的预订冲突时会被拒绝。
  durationMinutes: z.int().min(15).max(480).default(90),
  openedBy: dbId.nullable().default(null),
  // 员工开台的请求编号（M13）：同一个编号重发不会开第二次，也不会报「这桌已在用餐」。
  requestKey: z.string().regex(/^[\w-]{8,64}$/).optional(),
});

/** 撞了占用约束：查出最早冲突的那条占用的开始时间。只是给界面看的提示，查不到就是 null。 */
async function conflictStart(branchId: number, tableId: number, start: Date, end: Date, exec: Executor = db) {
  const blocks = await listBlocks(branchId, { start, end }, {}, exec);
  return blocks.find((b) => b.tableId === tableId)?.during.start ?? null;
}

/** 这张桌上活着的会话（用餐中 / 待清台）；没有返回 null。 */
async function liveState(tableId: number, exec: Executor): Promise<"dining" | "cleaning" | null> {
  const [row] = await exec
    .select({ status: tableSessions.status })
    .from(tableSessions)
    .where(and(eq(tableSessions.tableId, tableId), inArray(tableSessions.status, ["open", "closed"])));
  return row ? (row.status === "closed" ? "cleaning" : "dining") : null;
}

/**
 * 开台、换桌共用的错误翻译：唯一索引 → 桌已有会话；排他约束 → 时段被占。
 * 两个人同时往同一张空桌挪时，后到的可能先撞排他约束（对方刚占了桌）：这时桌上已经有会话，应报「桌被占用」，不是「有订座」。
 */
async function mapOccupyError(e: unknown, branchId: number, tableId: number, start: Date, end: Date, exec: Executor = db): Promise<never> {
  if (isUniqueViolation(e)) throw new TableInUseError(tableId, (await liveState(tableId, exec)) ?? "dining");
  if (e instanceof TableSlotTakenError) {
    const state = await liveState(tableId, exec);
    if (state) throw new TableInUseError(tableId, state);
    throw new TableBookedError(tableId, await conflictStart(branchId, tableId, start, end, exec));
  }
  throw e;
}

/**
 * 这个开台编号已经开过的会话；没开过返回 undefined。还在用餐、桌号一致 = 同一次开台又发了一遍；
 * 会话已结束或已换到别的桌 = 这次开台早就过去了，按「状态变了」报。
 */
async function replayOpen(branchId: number, requestKey: string, tableId: number, exec: Executor) {
  const [s] = await exec.select().from(tableSessions).where(and(inBranch(branchId), eq(tableSessions.requestKey, requestKey)));
  if (s && (s.status !== "open" || s.tableId !== tableId)) throw new SessionStateError(s.id, s.status);
  return s;
}

/**
 * 给散客开台：建会话，并占住这张桌 [now, now + 时长)（walk-in 占用）。
 *
 * 并发：两个服务员同时开同一张桌，先插入会话；后到的撞「每桌最多一个活会话」的唯一索引，
 * 抛 TableInUseError（恰好一个成功）。桌还没清台（已关台）时同样抛它，要先清台。
 * 和占用的关系：这个时段内桌上已有 active 占用（预订等）→ 抛 TableBookedError，带上冲突占用的开始时间，
 * 界面据此提示「几点有订座」并让人缩短时长或换桌；开台不会挤掉别人的预订。
  * 桌台不存在、已归档、不属于本店抛 TableNotFoundError。
 *
 * 带 requestKey 时同一个编号重发原样返回第一次开的会话（见 replayOpen）。
 *
 * 预订入座：传 blockId（预订已有的占用），采用它而不新建 walk-in 占用；占用不可用抛 BlockNotUsableError。
 * 传 exec（外层事务）时，会话和预订状态可以在同一个事务里一起提交 / 回滚（reservation 模块的 seatReservation 用）。
 */
export async function openTable(
  branchId: number,
  input: z.input<typeof openTableInput>,
  now = new Date(),
  exec: Executor = db,
): Promise<TableSession> {
  const data = openTableInput.parse(input);
  const replay = () => (data.requestKey ? replayOpen(branchId, data.requestKey, data.tableId, exec) : undefined);
  const before = await replay();
  if (before) return before;
  const table = await getTable(branchId, data.tableId, exec);
  if (!table?.isActive) throw new TableNotFoundError(data.tableId);
  const end = new Date(now.getTime() + data.durationMinutes * 60_000);
  try {
    return await exec.transaction(async (tx) => {
      // 加锁顺序和换桌一致：先锁桌台行、再写会话。反过来两边会互相等，数据库挑一个当死锁牺牲品（并发压测抓到过）。
      if (!(await lockTable(tx, data.tableId))) throw new TableNotFoundError(data.tableId);
      // 采用预订占用：先确认它确实是这张桌上有效的预订占用（来源是 reservation 模块，这里只认 branch-tables 的数据）。
      if (data.blockId !== undefined) {
        const block = await getBlock(branchId, data.blockId, tx);
        if (!block || !block.active || block.source !== "reservation" || block.tableId !== data.tableId) throw new BlockNotUsableError(data.blockId);
      }
      const [created] = await tx
        .insert(tableSessions)
        .values({ brandId: CURRENT_BRAND_ID, branchId, tableId: data.tableId, partySize: data.partySize, openedBy: data.openedBy, openedAt: now, requestKey: data.requestKey })
        .returning();
      const blockId = data.blockId ?? (await createBlock({ tableId: data.tableId, start: now, end, source: "walk_in", refId: created!.id }, tx)).id;
      const [row] = await tx.update(tableSessions).set({ blockId }).where(eq(tableSessions.id, created!.id)).returning();
      return row!;
    });
  } catch (e) {
    // 同一个请求并发进来两次：后到的撞唯一索引，这时认得出是自己那次。
    return (await replay()) ?? mapOccupyError(e, branchId, data.tableId, now, end, exec);
  }
}

/** 锁住一个会话（限定在本店内）。不存在或不是本店的抛 SessionNotFoundError。同一会话的开关台、换桌因此串行。 */
export async function lockSession(tx: Executor, branchId: number, id: number): Promise<TableSession> {
  const [row] = await tx
    .select()
    .from(tableSessions)
    .where(and(inBranch(branchId), eq(tableSessions.id, id)))
    .for("update");
  if (!row) throw new SessionNotFoundError(id);
  return row;
}

/**
 * 换桌：把用餐中的会话挪到另一张空桌。新桌占 [现在, max(原占用结束, 现在 + 30 分钟))，旧桌的占用释放。
 * 新桌有活会话（用餐或待清台）抛 TableInUseError；新桌时段被订走抛 TableBookedError；会话不在用餐中抛 SessionStateError。
 * 全程一个事务：任何一步失败，旧桌和会话都原样不动。挪到当前所在的桌是空操作。
 * fromTableId：员工看到的原桌。会话既不在目标桌、也不在原桌（同事刚换过）→ SessionStateError，不动。
 */
export async function moveSession(branchId: number, sessionId: number, toTableId: number, now = new Date(), fromTableId?: number): Promise<TableSession> {
  const target = await getTable(branchId, toTableId);
  if (!target?.isActive) throw new TableNotFoundError(toTableId);
  let end = now;
  try {
    return await db.transaction(async (tx) => {
      const s = await lockSession(tx, branchId, sessionId);
      if (s.status !== "open") throw new SessionStateError(s.id, s.status);
      if (s.tableId === toTableId) return s;
      if (fromTableId !== undefined && s.tableId !== fromTableId) throw new SessionStateError(s.id, s.status);
      const old = s.blockId === null ? null : await getBlock(branchId, s.blockId, tx);
      const activeOld = old?.active ? old : null;
      end = new Date(Math.max(activeOld?.during.end.getTime() ?? 0, now.getTime() + MIN_MOVE_MS));
      // 新占用沿用旧占用的来源：入座的预订换桌后，订座列表和改容量的检查按它找到现在坐的桌。
      const block = await createBlock({ tableId: toTableId, start: now, end, source: activeOld?.source ?? "walk_in", refId: activeOld ? activeOld.refId : s.id }, tx);
      const [row] = await tx.update(tableSessions).set({ tableId: toTableId, blockId: block.id }).where(eq(tableSessions.id, s.id)).returning();
      if (s.blockId !== null) await releaseBlock(s.blockId, tx);
      return row!;
    });
  } catch (e) {
    return mapOccupyError(e, branchId, toTableId, now, end);
  }
}

/**
 * 延长用餐（D9）：把用餐中会话的占用结束时间推后 30 分钟。新的结束 = max(原结束, 现在) + 30 分钟，
 * 所以客人已经超时很久时，点一次也是「从现在起再给 30 分钟」，不会还停在过去。
 * 后面有预订（或别的占用）挡着 → 抛 TableBookedError(startsAt)，占用不变；不自动延长，每次都由员工点。
 * 延长后从开台算起超过 MAX_BLOCK_MS → 抛 StayTooLongError，占用不变。
 * 会话不在用餐中抛 SessionStateError；会话没有可延长的占用（已释放 / 查不到）抛 BlockNotUsableError。同会话的操作先锁会话行，串行。
 * expectedEndAt：员工看到的结束时间（毫秒）。对不上（这次已经延过了、或同事刚延过）就不再延长，原样返回现在的结束时间。
 */
export async function extendSession(branchId: number, sessionId: number, now = new Date(), minutes = EXTEND_MINUTES, expectedEndAt?: number): Promise<{ session: TableSession; endsAt: Date }> {
  let tableId = 0;
  let from = now;
  let to = now;
  try {
    return await db.transaction(async (tx) => {
      const s = await lockSession(tx, branchId, sessionId);
      if (s.status !== "open") throw new SessionStateError(s.id, s.status);
      tableId = s.tableId;
      const block = s.blockId === null ? null : await getBlock(branchId, s.blockId, tx);
      if (!block?.active) throw new BlockNotUsableError(s.blockId ?? 0);
      if (expectedEndAt !== undefined && block.during.end.getTime() !== expectedEndAt) return { session: s, endsAt: block.during.end };
      from = block.during.end;
      to = new Date(Math.max(block.during.end.getTime(), now.getTime()) + minutes * 60_000);
      if (to.getTime() - block.during.start.getTime() > MAX_BLOCK_MS) throw new StayTooLongError(tableId);
      if (!(await extendBlockEnd(branchId, block.id, to, tx))) throw new BlockNotUsableError(block.id);
      return { session: s, endsAt: to };
    });
  } catch (e) {
    if (e instanceof TableSlotTakenError) throw new TableBookedError(tableId, await conflictStart(branchId, tableId, from, to));
    throw e;
  }
}

/**
 * 归档 / 恢复桌台（D10）：有活会话（用餐中或待清台）的桌不能归档，抛 TableHasLiveSessionError。
 * 检查在锁住桌台行的事务里做（branch-tables 的 setTableActive 的 beforeArchive 钩子）：和同时进来的开台串行——
 * 开台先提交就能看到它而拒绝；归档先提交，开台随后会发现桌台已归档而失败。恢复不受影响。
 */
export function setTableActiveGuarded(branchId: number, id: number, isActive: boolean): Promise<boolean> {
  return setTableActive(branchId, id, isActive, {
    beforeArchive: async (tx) => {
      const [row] = await tx
        .select({ status: tableSessions.status })
        .from(tableSessions)
        .where(and(eq(tableSessions.tableId, id), inArray(tableSessions.status, ["open", "closed"])))
        .limit(1);
      if (row) throw new TableHasLiveSessionError(id, row.status === "closed" ? "cleaning" : "dining");
    },
  });
}

/**
 * 关台（客人离座）：用餐中 → 待清台，并释放占用，这张桌的时段马上可以再订。
 * 重复调用（已关台、已清台）原样返回、不报错：两个人同时点、或网络重试都安全。
 * 结账（billing 的 markBillPaid）在自己的事务里调它，传 exec；没付款就关台走看板的关台按钮（见 ARCHITECTURE 第 28 节）。
 */
export async function closeSession(branchId: number, sessionId: number, now = new Date(), exec?: Executor): Promise<TableSession> {
  const run = async (tx: Executor) => {
    const s = await lockSession(tx, branchId, sessionId);
    if (s.status !== "open") return s;
    const [row] = await tx.update(tableSessions).set({ status: "closed", closedAt: now }).where(eq(tableSessions.id, s.id)).returning();
    if (s.blockId !== null) await releaseBlock(s.blockId, tx);
    // 客人走了，没处理的加水 / 帮忙 / 买单请求一并清掉（D31）。和发请求共用会话行锁，不会漏。
    await tx.update(serviceRequests).set({ resolvedAt: now, resolution: "closed" }).where(and(eq(serviceRequests.sessionId, s.id), isNull(serviceRequests.resolvedAt)));
    return row!;
  };
  // 传了外层事务（billing 的「标记已付」）就并进去：付款状态和关台同生共死。
  return exec ? run(exec) : db.transaction(run);
}

/**
 * 清台：待清台 → 空桌，会话结束成为历史。重复调用原样返回。
 * 还在用餐的会话不能清台（要先关台），抛 SessionStateError。
 */
export async function clearSession(branchId: number, sessionId: number, now = new Date()): Promise<TableSession> {
  return db.transaction(async (tx) => {
    const s = await lockSession(tx, branchId, sessionId);
    if (s.status === "cleared") return s;
    if (s.status === "open") throw new SessionStateError(s.id, s.status);
    const [row] = await tx.update(tableSessions).set({ status: "cleared", clearedAt: now }).where(eq(tableSessions.id, s.id)).returning();
    return row!;
  });
}

/** 这批会话里客人已经走了的（待清台 / 已清台）。会话状态只往前走，查到结束就不会再变回用餐中。 */
export async function listEndedSessionIds(sessionIds: number[]): Promise<number[]> {
  if (sessionIds.length === 0) return [];
  const rows = await db
    .select({ id: tableSessions.id })
    .from(tableSessions)
    .where(and(brandSessions, inArray(tableSessions.id, sessionIds), inArray(tableSessions.status, ["closed", "cleared"])));
  return rows.map((r) => r.id);
}

/** 本店还没清台的会话（用餐中 + 待清台）。 */
export async function listLiveSessions(branchId: number, exec: Executor = db): Promise<TableSession[]> {
  return exec
    .select()
    .from(tableSessions)
    .where(and(inBranch(branchId), inArray(tableSessions.status, ["open", "closed"])));
}

/**
 * 桌态看板的数据：把桌台（branch-tables）、未来 24 小时的占用（branch-tables）和未清台的会话（本模块）
 * 拼在一起，交给 branch-tables 的纯函数推导四种桌态。三次读取不在同一个事务里，轮询 3–5 秒一次，偶尔错位一拍没关系。
 */
export async function getFloor(branchId: number, now = new Date()): Promise<Floor> {
  const [areas, tables, upcoming, sessions, requests] = await Promise.all([
    listAreas(branchId),
    listTables(branchId),
    listBlocks(branchId, { start: now, end: new Date(now.getTime() + DAY_MS) }),
    listLiveSessions(branchId),
    listFloorRequests(branchId),
  ]);
  // 超时的用餐：占用的结束时间已过，上面按「与未来重叠」查不到它，但看板要靠它显示「超时」徽章和「延长」按钮（D9），所以按会话单独补取。
  const have = new Set(upcoming.map((b) => b.id));
  const overdue = await Promise.all(
    sessions.filter((s) => s.status === "open" && s.blockId !== null && !have.has(s.blockId)).map((s) => getBlock(branchId, s.blockId!)),
  );
  const blocks = [...upcoming, ...overdue.filter((b): b is NonNullable<typeof b> => b !== null && b.active)];
  const floor = deriveFloor({
    areas: areas.map((a) => ({ id: a.id, name: a.name })),
    tables,
    blocks: blocks.map((b) => ({ id: b.id, tableId: b.tableId, source: b.source, start: b.during.start, end: b.during.end, refId: b.refId })),
    sessions: sessions.map((s) => ({
      id: s.id,
      tableId: s.tableId,
      status: s.status === "open" ? "open" : "closed",
      partySize: s.partySize,
      openedAt: s.openedAt,
      closedAt: s.closedAt,
      blockId: s.blockId,
    })),
    now,
  });
  // 食客的请求挂在会话上（换桌跟着走），这里贴到对应的桌上。
  return { ...floor, tables: floor.tables.map((t) => (t.session && requests.has(t.session.id) ? { ...t, requests: requests.get(t.session.id) } : t)) };
}
