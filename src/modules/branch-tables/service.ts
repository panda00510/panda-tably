import { randomBytes } from "node:crypto";
import { and, asc, eq, gt, gte, isNotNull, max, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { requiredLocalizedTextInput } from "@/i18n/localized-text-input";
import { dbId, textInput } from "@/lib/input";
import { db, type Db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { lockSortOrder } from "@/lib/db/sort-lock";
import { isDeadlock, isExclusionViolation, isForeignKeyViolation, isUniqueViolation } from "@/lib/db/errors";
import { findFreeSpot, isFree, type Cell } from "./layout";
import { BLOCK_SOURCES, diningAreas, diningTables, tableBlocks, type BlockSource, type TimeRange } from "./schema";

export type DiningArea = typeof diningAreas.$inferSelect;
export type DiningTable = typeof diningTables.$inferSelect;
export type TableBlock = typeof tableBlocks.$inferSelect;

const brandAreas = eq(diningAreas.brandId, CURRENT_BRAND_ID);
const brandTables = eq(diningTables.brandId, CURRENT_BRAND_ID);
const brandBlocks = eq(tableBlocks.brandId, CURRENT_BRAND_ID);

export class AreaNotFoundError extends Error {
  constructor(id: number) {
    super(`Dining area ${id} not found`);
  }
}
export class AreaNotEmptyError extends Error {
  constructor(id: number) {
    super(`Dining area ${id} still has tables`);
  }
}
export class TableNotFoundError extends Error {
  constructor(id: number) {
    super(`Table ${id} not found or archived`);
  }
}
export class TableCodeTakenError extends Error {
  constructor(code: string) {
    super(`Table code "${code}" is already in use in this branch`);
  }
}
export class TableHasUpcomingBlocksError extends Error {
  constructor(id: number) {
    super(`Table ${id} has active reservations or sessions that have not ended`);
  }
}
/** 这张桌有活会话（用餐中或待清台），不能归档（D10）。会话属于 qr-ordering，由它的 setTableActiveGuarded 检查后抛出。 */
export class TableHasLiveSessionError extends Error {
  constructor(
    id: number,
    readonly state: "dining" | "cleaning",
  ) {
    super(`Table ${id} has a live session (${state})`);
  }
}
/** 已归档的桌不接受修改（常见于编辑面板开着时别人归档了它）：让改的人知道。 */
export class TableArchivedError extends Error {
  constructor(id: number) {
    super(`Table ${id} has been archived`);
  }
}
/** 这张桌上还有没结束、人数超过新容量的预订，不能改小（D45）。预订属于 reservation，由它的 updateTableGuarded 检查后抛出。 */
export class TableTooSmallError extends Error {
  constructor(
    readonly count: number,
    readonly earliestAt: Date,
  ) {
    super(`${count} unfinished reservation(s) are larger than the new capacity`);
  }
}
/** 摆放的位置超出平面图，或压住了同区域的另一张桌。 */
export class TableSpotInvalidError extends Error {
  constructor(id: number) {
    super(`Table ${id} cannot be placed there`);
  }
}
/** 区域平面图已经没有空位了。 */
export class LayoutFullError extends Error {
  constructor(areaId: number) {
    super(`Dining area ${areaId} has no free spot left`);
  }
}
/** 这张桌这个时段已被占用（排他约束 23P01，或同时抢占时的死锁 40P01）。预订引擎据此换下一张候选桌。 */
export class TableSlotTakenError extends Error {
  constructor(tableId: number) {
    super(`Table ${tableId} is already taken for that time`);
  }
}

// ---------- 区域 ----------

export const areaInput = z.object({ name: requiredLocalizedTextInput(60) });

export async function listAreas(branchId: number): Promise<DiningArea[]> {
  return db
    .select()
    .from(diningAreas)
    .where(and(brandAreas, eq(diningAreas.branchId, branchId)))
    .orderBy(asc(diningAreas.sortOrder), asc(diningAreas.id));
}

/** 新区域排在最后。门店不存在时由外键报错。 */
export async function createArea(branchId: number, input: z.input<typeof areaInput>): Promise<DiningArea> {
  const data = areaInput.parse(input);
  return db.transaction(async (tx) => {
    await lockSortOrder(tx, `areas:${branchId}`);
    const [top] = await tx
      .select({ last: max(diningAreas.sortOrder) })
      .from(diningAreas)
      .where(and(brandAreas, eq(diningAreas.branchId, branchId)));
    const [row] = await tx
      .insert(diningAreas)
      .values({ ...data, brandId: CURRENT_BRAND_ID, branchId, sortOrder: (top?.last ?? -1) + 1 })
      .returning();
    return row!;
  });
}

export async function updateArea(branchId: number, id: number, input: z.input<typeof areaInput>): Promise<DiningArea | null> {
  const data = areaInput.parse(input);
  const [row] = await db
    .update(diningAreas)
    .set(data)
    .where(and(brandAreas, eq(diningAreas.branchId, branchId), eq(diningAreas.id, id)))
    .returning();
  return row ?? null;
}

/** 只能删没有桌台的区域（含已归档的桌台：历史记录还引用它们）。有桌台抛 AreaNotEmptyError。 */
export async function deleteArea(branchId: number, id: number): Promise<boolean> {
  try {
    const rows = await db
      .delete(diningAreas)
      .where(and(brandAreas, eq(diningAreas.branchId, branchId), eq(diningAreas.id, id)))
      .returning({ id: diningAreas.id });
    return rows.length > 0;
  } catch (e) {
    if (isForeignKeyViolation(e)) throw new AreaNotEmptyError(id);
    throw e;
  }
}

// ---------- 桌台 ----------

export const tableInput = z
  .object({
    areaId: dbId,
    code: textInput().trim().min(1).max(20),
    capacityMin: z.int().min(1).max(100).default(1),
    capacityMax: z.int().min(1).max(100),
  })
  .refine((t) => t.capacityMax >= t.capacityMin, { path: ["capacityMax"], message: "Max capacity must be at least min" });

/**
 * 桌台二维码里的 token：16 字节随机数（128 位），不可猜、不含桌号等信息。
 * ponytail: 冲突概率可忽略，不做重试；真撞上了唯一索引会报错。
 */
export const generateQrToken = () => randomBytes(16).toString("base64url");

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * 锁住区域行（排他）。摆位（新建、挪动、换区域、恢复）都先锁区域再读「同区域已摆的桌」再写，
 * 同一区域的摆位因此串行，不会出现两张桌压在同一格。区域不存在或不属于本店抛 AreaNotFoundError。
 * 加锁顺序统一为「区域 → 桌台行」，避免互相等待。
 */
async function lockArea(tx: Tx, branchId: number, areaId: number) {
  const [row] = await tx
    .select({ id: diningAreas.id })
    .from(diningAreas)
    .where(and(brandAreas, eq(diningAreas.branchId, branchId), eq(diningAreas.id, areaId)))
    .for("update");
  if (!row) throw new AreaNotFoundError(areaId);
}

/** 区域里已摆上图的在用桌台（可排除某一张）。 */
async function placedCells(tx: Tx, areaId: number, exceptId?: number): Promise<Cell[]> {
  const rows = await tx
    .select({ x: diningTables.posX, y: diningTables.posY })
    .from(diningTables)
    .where(
      and(
        eq(diningTables.areaId, areaId),
        eq(diningTables.isActive, true),
        isNotNull(diningTables.posX),
        exceptId === undefined ? undefined : ne(diningTables.id, exceptId),
      ),
    );
  return rows.map((r) => ({ x: r.x!, y: r.y! }));
}

/** 桌号重复（在用的桌台里）和二维码 token 撞车都是 23505；后者概率可忽略，所以统一当作桌号重复。 */
function mapTableWriteError(e: unknown, code: string): never {
  if (isUniqueViolation(e)) throw new TableCodeTakenError(code);
  throw e;
}

export async function listTables(branchId: number, opts: { includeArchived?: boolean } = {}): Promise<DiningTable[]> {
  const scope = and(brandTables, eq(diningTables.branchId, branchId));
  return db
    .select()
    .from(diningTables)
    .innerJoin(diningAreas, eq(diningAreas.id, diningTables.areaId))
    .where(opts.includeArchived ? scope : and(scope, eq(diningTables.isActive, true)))
    .orderBy(asc(diningAreas.sortOrder), asc(diningAreas.id), asc(diningTables.code))
    .then((rows) => rows.map((r) => r.dining_tables));
}

export async function getTable(branchId: number, id: number, exec: Executor = db): Promise<DiningTable | null> {
  const [row] = await exec
    .select()
    .from(diningTables)
    .where(and(brandTables, eq(diningTables.branchId, branchId), eq(diningTables.id, id)));
  return row ?? null;
}

/** 新桌自动摆在区域平面图的第一个空位；图满了就不摆（pos 为空），由界面提示。 */
export async function createTable(branchId: number, input: z.input<typeof tableInput>): Promise<DiningTable> {
  const data = tableInput.parse(input);
  try {
    return await db.transaction(async (tx) => {
      await lockArea(tx, branchId, data.areaId);
      const spot = findFreeSpot(await placedCells(tx, data.areaId));
      const [row] = await tx
        .insert(diningTables)
        .values({ ...data, brandId: CURRENT_BRAND_ID, branchId, qrToken: generateQrToken(), posX: spot?.x ?? null, posY: spot?.y ?? null })
        .returning();
      return row!;
    });
  } catch (e) {
    mapTableWriteError(e, data.code);
  }
}

/**
 * 改桌号、区域、容量。二维码 token 不变（桌号改了，贴在桌上的码仍然有效）。换区域时重新摆到新区域的第一个空位。
 * beforeShrink：最多人数改小时，在锁住桌台行的事务里调用，抛错就什么都不改（和归档的 beforeArchive 一样）。
 */
export async function updateTable(
  branchId: number,
  id: number,
  /** `opened`：打开编辑面板时看到的值。带了就只写改过的字段，别处刚改的其他字段不盖掉。 */
  input: z.input<typeof tableInput> & { opened?: z.input<typeof tableInput> },
  opts: { beforeShrink?: (tx: Executor, capacityMax: number) => Promise<void> } = {},
): Promise<DiningTable | null> {
  const data = tableInput.parse(input);
  const opened = input.opened ? tableInput.parse(input.opened) : null;
  try {
    return await db.transaction(async (tx) => {
      // 没换区域就不锁打开时的那个区域（别人可能已经把桌挪走、把它删了）。
      if (!opened || opened.areaId !== data.areaId) await lockArea(tx, branchId, data.areaId);
      const [current] = await tx
        .select()
        .from(diningTables)
        .where(and(brandTables, eq(diningTables.branchId, branchId), eq(diningTables.id, id)))
        .for("update");
      if (!current) return null;
      if (!current.isActive) throw new TableArchivedError(id);
      const keep = <K extends keyof typeof data>(k: K) => (opened && data[k] === opened[k] ? current[k] : data[k]);
      // 合起来再校验一遍：两人各改一头容量时可能变成最少大于最多。
      const next = tableInput.parse({ areaId: keep("areaId"), code: keep("code"), capacityMin: keep("capacityMin"), capacityMax: keep("capacityMax") });
      if (next.capacityMax < current.capacityMax) await opts.beforeShrink?.(tx, next.capacityMax);
      const moved = current.areaId !== next.areaId;
      const spot = moved ? findFreeSpot(await placedCells(tx, next.areaId)) : null;
      const [row] = await tx
        .update(diningTables)
        .set(moved ? { ...next, posX: spot?.x ?? null, posY: spot?.y ?? null } : next)
        .where(eq(diningTables.id, id))
        .returning();
      return row ?? null;
    });
  } catch (e) {
    mapTableWriteError(e, data.code);
  }
}

/**
 * 把桌台挪到平面图上的某个格子。超出图或压住别的桌抛 TableSpotInvalidError；桌台不存在、已归档返回 null。
 * 挪到原位置是空操作。
 */
export async function moveTable(branchId: number, id: number, to: Cell): Promise<DiningTable | null> {
  return withPlacement(branchId, id, async (tx, table) => {
    if (!isFree(await placedCells(tx, table.areaId, id), to)) throw new TableSpotInvalidError(id);
    return to;
  });
}

/** 把还没摆上图的桌台（图曾经满过、或刚从归档恢复时没位置）摆到第一个空位；图满了抛 LayoutFullError。 */
export async function placeTable(branchId: number, id: number): Promise<DiningTable | null> {
  return withPlacement(branchId, id, async (tx, table) => {
    if (table.posX !== null) return { x: table.posX, y: table.posY! };
    const spot = findFreeSpot(await placedCells(tx, table.areaId, id));
    if (!spot) throw new LayoutFullError(table.areaId);
    return spot;
  });
}

async function withPlacement(
  branchId: number,
  id: number,
  decide: (tx: Tx, table: DiningTable) => Promise<Cell>,
): Promise<DiningTable | null> {
  return db.transaction(async (tx) => {
    // 先不加锁读出区域，再按「区域 → 桌台」的顺序加锁，之后重读一遍（期间桌台可能被换了区域）。
    const [probe] = await tx
      .select({ areaId: diningTables.areaId })
      .from(diningTables)
      .where(and(brandTables, eq(diningTables.branchId, branchId), eq(diningTables.id, id)));
    if (!probe) return null;
    await lockArea(tx, branchId, probe.areaId);
    const [table] = await tx
      .select()
      .from(diningTables)
      .where(and(brandTables, eq(diningTables.branchId, branchId), eq(diningTables.id, id)))
      .for("update");
    if (!table || !table.isActive || table.areaId !== probe.areaId) return null;
    const at = await decide(tx, table);
    const [row] = await tx.update(diningTables).set({ posX: at.x, posY: at.y }).where(eq(diningTables.id, id)).returning();
    return row ?? null;
  });
}

/**
 * 归档 / 恢复。归档后不能再被订、不能扫码，历史记录保留。
 * 还有没结束的占用（预订或用餐中）时不能归档；先锁住桌台行再检查，和 createBlock 的「共享锁」配合，不会漏掉同时进来的预订。
 * 恢复时桌号可能已被新桌占用，抛 TableCodeTakenError。
 */
export type SetTableActiveOptions = {
  /**
   * 归档前在锁住桌台行的事务里再检查一次（D10：有活会话不能归档）。branch-tables 不认识会话（会话在 qr-ordering），
   * 所以由 qr-ordering 的 setTableActiveGuarded 把检查传进来；抛错即拒绝，事务回滚。
   */
  beforeArchive?: (tx: Executor) => Promise<void>;
};

export async function setTableActive(branchId: number, id: number, isActive: boolean, opts: SetTableActiveOptions = {}): Promise<boolean> {
  let code = "";
  try {
    // 若在探测区域和锁住桌台行之间，桌台被并发换到了别的区域，重跑一次锁住新区域（保持「区域 → 桌台」加锁顺序，不拿错区域的空位）。
    for (let attempt = 0; attempt < 3; attempt++) {
      const outcome = await db.transaction(async (tx): Promise<boolean | "retry"> => {
        const [probe] = await tx
          .select({ areaId: diningTables.areaId })
          .from(diningTables)
          .where(and(brandTables, eq(diningTables.branchId, branchId), eq(diningTables.id, id)));
        if (!probe) return false;
        await lockArea(tx, branchId, probe.areaId); // 加锁顺序：区域 → 桌台
        const [row] = await tx
          .select({ id: diningTables.id, areaId: diningTables.areaId, code: diningTables.code, isActive: diningTables.isActive })
          .from(diningTables)
          .where(and(brandTables, eq(diningTables.branchId, branchId), eq(diningTables.id, id)))
          .for("update");
        if (!row) return false;
        if (row.areaId !== probe.areaId) return "retry";
        code = row.code;
        if (row.isActive === isActive) return true; // 已经是目标状态：不动，也不改摆位
        if (!isActive) {
          await opts.beforeArchive?.(tx);
          const [busy] = await tx
            .select({ id: tableBlocks.id })
            .from(tableBlocks)
            .where(and(eq(tableBlocks.tableId, id), eq(tableBlocks.active, true), gt(sql`upper(${tableBlocks.during})`, sql`now()`)))
            .limit(1);
          if (busy) throw new TableHasUpcomingBlocksError(id);
        }
        // 归档时让出平面图上的位置；恢复时摆到第一个空位（图满了就先不摆）。
        const spot = isActive ? findFreeSpot(await placedCells(tx, row.areaId)) : null;
        await tx.update(diningTables).set({ isActive, posX: spot?.x ?? null, posY: spot?.y ?? null }).where(eq(diningTables.id, id));
        return true;
      });
      if (outcome !== "retry") return outcome;
    }
    return false;
  } catch (e) {
    if (isUniqueViolation(e)) throw new TableCodeTakenError(code);
    throw e;
  }
}

/** 重新生成二维码 token（码被拍照外传、或贴错了桌）。旧码立刻失效。 */
export async function regenerateQrToken(branchId: number, id: number): Promise<DiningTable | null> {
  const [row] = await db
    .update(diningTables)
    .set({ qrToken: generateQrToken() })
    .where(and(brandTables, eq(diningTables.branchId, branchId), eq(diningTables.id, id)))
    .returning();
  return row ?? null;
}

/** 食客扫码：按 token 找桌台。归档的桌台找不到。食客端要再校验门店是否营业、桌台是否有开着的会话。 */
export async function getTableByToken(token: string): Promise<DiningTable | null> {
  if (!token || token.length > 64) return null;
  const [row] = await db
    .select()
    .from(diningTables)
    .where(and(brandTables, eq(diningTables.qrToken, token), eq(diningTables.isActive, true)));
  return row ?? null;
}

// ---------- 桌台占用（防撞单） ----------

export const MAX_BLOCK_MS = 24 * 60 * 60 * 1000; // 一次占用最长 24 小时，挡住手误和恶意的超长占座

export const blockInput = z
  .object({
    tableId: dbId,
    start: z.date(),
    end: z.date(),
    source: z.enum(BLOCK_SOURCES),
    refId: dbId.nullable().default(null),
  })
  .refine((b) => b.end > b.start, { path: ["end"], message: "End must be after start" })
  .refine((b) => b.end.getTime() - b.start.getTime() <= MAX_BLOCK_MS, { path: ["end"], message: "Too long" });

/** 数据库连接，或外层事务（传外层事务时，占用在其中的保存点里执行）。 */
export type Executor = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * 锁住桌台行（NO KEY UPDATE），并在锁下确认它还在用、坐得下 minCapacity 人；false = 不行。
 * 锁外挑桌时看到的容量可能正被人改小（updateTable 锁同一行），以拿到锁之后读到的为准。
 * 这把锁和 setTableActive 的「先锁后查」配合，保证归档和占用不会同时漏过对方；同时让同一张桌上的占用排队——
 * 否则两个事务各自塞进重叠的行、互相等对方，Postgres 只能挑一个报死锁（要等 1 秒的死锁检测）。不影响外键检查（FOR KEY SHARE 与它兼容）。
 */
export async function lockTable(tx: Executor, tableId: number, minCapacity = 0): Promise<boolean> {
  const [row] = await tx
    .select({ id: diningTables.id })
    .from(diningTables)
    .where(and(brandTables, eq(diningTables.id, tableId), eq(diningTables.isActive, true), gte(diningTables.capacityMax, minCapacity)))
    .for("no key update");
  return row !== undefined;
}

/**
 * 占住一张桌的一个时段，区间是半开的 [start, end)。
 * 防撞单靠数据库的排他约束，不靠应用层先查后写：两个请求同时抢，恰好一个成功，另一个抛 TableSlotTakenError。
 * 桌台不存在、已归档、或不属于本品牌抛 TableNotFoundError。
 *
 * 预订引擎要把「占桌 + 写预订」放进同一个事务时，把外层事务传给 exec：撞约束只回滚这一次占用（保存点），
 * 外层事务还能继续，可以马上换下一张桌重试。
 */
export async function createBlock(input: z.input<typeof blockInput>, exec: Executor = db, minCapacity = 0): Promise<TableBlock> {
  const { start, end, ...data } = blockInput.parse(input);
  try {
    return await exec.transaction(async (tx) => {
      if (!(await lockTable(tx, data.tableId, minCapacity))) throw new TableNotFoundError(data.tableId);
      const [row] = await tx
        .insert(tableBlocks)
        .values({ ...data, brandId: CURRENT_BRAND_ID, during: { start, end } })
        .returning();
      return row!;
    });
  } catch (e) {
    if (isExclusionViolation(e) || isDeadlock(e)) throw new TableSlotTakenError(data.tableId); // 死锁牺牲品等同于被对方抢先
    throw e;
  }
}

/**
 * 改一条 active 占用的起点或终点（另一头不变）；同样的 24 小时上限和半开区间校验。
 * 先锁桌台行（和 createBlock 同一把锁，同桌的占用改动排队），再 UPDATE：撞上同桌别的占用时数据库排他约束拒绝，抛 TableSlotTakenError，原占用不变。
 * 占用不存在、不属于本店或已释放返回 null。
 */
async function resizeBlock(branchId: number, blockId: number, change: { start?: Date; end?: Date }, exec: Executor): Promise<TableBlock | null> {
  try {
    return await exec.transaction(async (tx) => {
      const block = await getBlock(branchId, blockId, tx);
      if (!block?.active) return null;
      const { start, end } = blockInput.parse({ tableId: block.tableId, ...block.during, ...change, source: block.source, refId: block.refId });
      await tx.select({ id: diningTables.id }).from(diningTables).where(eq(diningTables.id, block.tableId)).for("no key update");
      const [row] = await tx
        .update(tableBlocks)
        .set({ during: { start, end } })
        .where(and(brandBlocks, eq(tableBlocks.id, blockId), eq(tableBlocks.active, true)))
        .returning();
      return row ?? null;
    });
  } catch (e) {
    if (isExclusionViolation(e) || isDeadlock(e)) throw new TableSlotTakenError((await getBlock(branchId, blockId, exec))?.tableId ?? 0);
    throw e;
  }
}

/** 延长用餐（D9）：把占用的结束时间改成 newEnd。见 resizeBlock。 */
export const extendBlockEnd = (branchId: number, blockId: number, newEnd: Date, exec: Executor = db) => resizeBlock(branchId, blockId, { end: newEnd }, exec);

/** 提前入座：把占用的起点提前到 newStart（实际入座时刻）。见 resizeBlock。 */
export const extendBlockStart = (branchId: number, blockId: number, newStart: Date, exec: Executor = db) =>
  resizeBlock(branchId, blockId, { start: newStart }, exec);

/** 释放占用（取消预订、结账清台）：保留记录，active 置 false，时段立刻可以再订。重复调用没有副作用。传外层事务时一起提交 / 回滚。 */
export async function releaseBlock(id: number, exec: Executor = db): Promise<boolean> {
  const rows = await exec
    .update(tableBlocks)
    .set({ active: false })
    .where(and(brandBlocks, eq(tableBlocks.id, id)))
    .returning({ id: tableBlocks.id });
  return rows.length > 0;
}

/** 按 id 取一条占用（含已释放的），限定本店；不存在或不是本店的返回 null。 */
export async function getBlock(branchId: number, id: number, exec: Executor = db): Promise<TableBlock | null> {
  const [row] = await exec
    .select({ block: tableBlocks })
    .from(tableBlocks)
    .innerJoin(diningTables, eq(diningTables.id, tableBlocks.tableId))
    .where(and(brandBlocks, eq(diningTables.branchId, branchId), eq(tableBlocks.id, id)));
  return row?.block ?? null;
}

/** 某个来源对象（如一条预订）名下仍 active 的占用；没有返回 null。约定每个对象同时最多一条 active。 */
export async function getActiveBlockByRef(branchId: number, source: BlockSource, refId: number, exec: Executor = db): Promise<TableBlock | null> {
  const [row] = await exec
    .select({ block: tableBlocks })
    .from(tableBlocks)
    .innerJoin(diningTables, eq(diningTables.id, tableBlocks.tableId))
    .where(and(brandBlocks, eq(diningTables.branchId, branchId), eq(tableBlocks.source, source), eq(tableBlocks.refId, refId), eq(tableBlocks.active, true)))
    .orderBy(asc(tableBlocks.id))
    .limit(1);
  return row?.block ?? null;
}

/** 本店在 [from, to) 内有交集的占用（默认只看 active）。桌态看板和预订引擎用。 */
export async function listBlocks(
  branchId: number,
  range: TimeRange,
  opts: { includeReleased?: boolean } = {},
  exec: Executor = db,
): Promise<TableBlock[]> {
  const overlaps = sql`${tableBlocks.during} && tstzrange(${range.start.toISOString()}::timestamptz, ${range.end.toISOString()}::timestamptz, '[)')`;
  const rows = await exec
    .select({ block: tableBlocks })
    .from(tableBlocks)
    .innerJoin(diningTables, eq(diningTables.id, tableBlocks.tableId))
    .where(and(brandBlocks, eq(diningTables.branchId, branchId), overlaps, opts.includeReleased ? undefined : eq(tableBlocks.active, true)))
    .orderBy(asc(sql`lower(${tableBlocks.during})`), asc(tableBlocks.id));
  return rows.map((r) => r.block);
}
