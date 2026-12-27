import { eq, inArray } from "drizzle-orm";
import type { DatabaseError } from "pg";
import { ZodError } from "zod";
import { afterAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { isForeignKeyViolation } from "@/lib/db/errors";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试造门店数据
import { GRID_COLS, GRID_ROWS, TABLE_SPAN } from "./layout";
import { diningAreas, diningTables, tableBlocks } from "./schema";
import {
  AreaNotEmptyError,
  AreaNotFoundError,
  createArea,
  createBlock,
  createTable,
  deleteArea,
  generateQrToken,
  getTable,
  getTableByToken,
  LayoutFullError,
  listAreas,
  listBlocks,
  listTables,
  moveTable,
  placeTable,
  regenerateQrToken,
  releaseBlock,
  setTableActive,
  TableArchivedError, TableCodeTakenError,
  TableHasUpcomingBlocksError,
  TableNotFoundError,
  TableSlotTakenError,
  TableSpotInvalidError,
  updateArea,
  updateTable,
} from "./service";

// 测试库在各测试文件间共享：只看、只删自己建的数据。
const suffix = Math.random().toString(36).slice(2, 8);
const branchIds: number[] = [];

async function makeBranch() {
  const [b] = await db
    .insert(branches)
    .values({ slug: `tables-${suffix}-${branchIds.length}`, name: { en: "Tables test" } })
    .returning();
  branchIds.push(b!.id);
  return b!.id;
}

/** 一家新门店 + 一个区域 + 一张桌（默认 2 人桌 T1），大多数用例够用。 */
async function setup(code = "T1") {
  const branchId = await makeBranch();
  const area = await createArea(branchId, { name: { en: "Hall" } });
  const table = await createTable(branchId, { areaId: area.id, code, capacityMax: 2 });
  return { branchId, area, table };
}

afterAll(async () => {
  if (branchIds.length) {
    const tables = await db.select({ id: diningTables.id }).from(diningTables).where(inArray(diningTables.branchId, branchIds));
    if (tables.length)
      await db.delete(tableBlocks).where(
        inArray(
          tableBlocks.tableId,
          tables.map((t) => t.id),
        ),
      );
    await db.delete(diningTables).where(inArray(diningTables.branchId, branchIds));
    await db.delete(diningAreas).where(inArray(diningAreas.branchId, branchIds));
    for (const id of branchIds) await db.delete(branches).where(eq(branches.id, id));
  }
  await pool.end();
});

// 都在将来，这样「归档前要检查未结束的占用」的逻辑能看到它们。
const at = (hour: number, minute = 0) => new Date(Date.UTC(2035, 5, 15, hour, minute));

describe("areas", () => {
  test("new areas go last; rename works; names are required; scoped to the branch", async () => {
    const branchId = await makeBranch();
    const other = await makeBranch();
    const a = await createArea(branchId, { name: { en: "Hall", zh: "大厅" } });
    const b = await createArea(branchId, { name: { en: "Patio" } });
    expect(b.sortOrder).toBeGreaterThan(a.sortOrder);
    expect(a.brandId).toBe(1);

    expect((await updateArea(branchId, a.id, { name: { en: "Main hall" } }))?.name).toEqual({ en: "Main hall" });
    expect(await updateArea(other, a.id, { name: { en: "Hijacked" } })).toBeNull(); // 别家门店的 id 改不动
    expect((await listAreas(branchId)).map((x) => x.id)).toEqual([a.id, b.id]);
    expect(await listAreas(other)).toEqual([]);

    await expect(createArea(branchId, { name: { en: "  ", zh: "" } })).rejects.toBeInstanceOf(ZodError);
  });

  test("an unknown branch is rejected by the foreign key", async () => {
    await expect(createArea(2_000_000_000, { name: { en: "Ghost" } })).rejects.toSatisfy(isForeignKeyViolation);
  });

  test("an area with tables (even archived ones) cannot be deleted; an empty one can", async () => {
    const { branchId, area, table } = await setup();
    await expect(deleteArea(branchId, area.id)).rejects.toBeInstanceOf(AreaNotEmptyError);
    await setTableActive(branchId, table.id, false);
    await expect(deleteArea(branchId, area.id)).rejects.toBeInstanceOf(AreaNotEmptyError);

    const empty = await createArea(branchId, { name: { en: "Empty" } });
    expect(await deleteArea(await makeBranch(), empty.id)).toBe(false); // 别家门店删不掉
    expect(await deleteArea(branchId, empty.id)).toBe(true);
    expect(await deleteArea(branchId, empty.id)).toBe(false);
  });
});

describe("tables", () => {
  test("creating a table fills defaults and a random, URL-safe, unique QR token", async () => {
    const { branchId, area, table } = await setup("A1");
    const second = await createTable(branchId, { areaId: area.id, code: " A2 ", capacityMin: 2, capacityMax: 4 });
    expect(table).toMatchObject({ brandId: 1, branchId, code: "A1", capacityMin: 1, capacityMax: 2, isActive: true });
    expect(second.code).toBe("A2"); // 桌号去掉首尾空格
    expect(table.qrToken).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(second.qrToken).not.toBe(table.qrToken);
    expect(generateQrToken()).not.toBe(generateQrToken());
  });

  test("capacity must satisfy 1 <= min <= max <= 100; the code is required", async () => {
    const { branchId, area } = await setup();
    const make = (o: Record<string, unknown>) =>
      createTable(branchId, { areaId: area.id, code: "X", capacityMax: 4, ...o } as Parameters<typeof createTable>[1]);
    await expect(make({ capacityMin: 5, capacityMax: 4 })).rejects.toBeInstanceOf(ZodError);
    await expect(make({ capacityMin: 0 })).rejects.toBeInstanceOf(ZodError);
    await expect(make({ capacityMax: 101 })).rejects.toBeInstanceOf(ZodError);
    await expect(make({ capacityMax: 2.5 })).rejects.toBeInstanceOf(ZodError);
    await expect(make({ code: "   " })).rejects.toBeInstanceOf(ZodError);
    await expect(make({ code: "x".repeat(21) })).rejects.toBeInstanceOf(ZodError);
  });

  test("the area must belong to the same branch (service check, plus a composite foreign key as backstop)", async () => {
    const { area } = await setup();
    const other = await makeBranch();
    await expect(createTable(other, { areaId: area.id, code: "Z1", capacityMax: 2 })).rejects.toBeInstanceOf(AreaNotFoundError);

    // 绕过 service 直接写库，数据库也拒绝：桌台和区域必须同店。
    const err = await db
      .insert(diningTables)
      .values({ branchId: other, areaId: area.id, code: "Z2", capacityMax: 2, qrToken: generateQrToken() })
      .then(() => null, (e: unknown) => e);
    expect(err).toSatisfy(isForeignKeyViolation);
  });

  test("table codes are unique among active tables of a branch, and can be reused after archiving", async () => {
    const { branchId, area, table } = await setup("A1");
    const otherBranch = await setup("A1"); // 别家门店同桌号没问题
    expect(otherBranch.table.code).toBe("A1");

    await expect(createTable(branchId, { areaId: area.id, code: "A1", capacityMax: 4 })).rejects.toBeInstanceOf(TableCodeTakenError);

    await setTableActive(branchId, table.id, false);
    const reborn = await createTable(branchId, { areaId: area.id, code: "A1", capacityMax: 4 });
    expect(reborn.id).not.toBe(table.id);
    await expect(setTableActive(branchId, table.id, true)).rejects.toBeInstanceOf(TableCodeTakenError); // 桌号被新桌占了，不能恢复旧桌
    expect((await getTable(branchId, table.id))?.isActive).toBe(false);
  });

  test("archived tables disappear from the default list and can be restored", async () => {
    const { branchId, area, table } = await setup("A1");
    const keep = await createTable(branchId, { areaId: area.id, code: "A2", capacityMax: 4 });
    expect(await setTableActive(branchId, table.id, false)).toBe(true);
    expect((await listTables(branchId)).map((t) => t.id)).toEqual([keep.id]);
    expect((await listTables(branchId, { includeArchived: true })).map((t) => t.id).sort()).toEqual([table.id, keep.id].sort());

    expect(await setTableActive(branchId, table.id, true)).toBe(true);
    expect(await listTables(branchId)).toHaveLength(2);
    expect(await setTableActive(branchId, 2_000_000_000, false)).toBe(false);
    expect(await setTableActive(await makeBranch(), table.id, false)).toBe(false); // 别家门店归档不了
  });

  test("tables are listed by area order, then code", async () => {
    const branchId = await makeBranch();
    const hall = await createArea(branchId, { name: { en: "Hall" } });
    const patio = await createArea(branchId, { name: { en: "Patio" } });
    const make = (areaId: number, code: string) => createTable(branchId, { areaId, code, capacityMax: 2 });
    const [p1, h2, h1] = [await make(patio.id, "P1"), await make(hall.id, "H2"), await make(hall.id, "H1")];
    expect((await listTables(branchId)).map((t) => t.id)).toEqual([h1.id, h2.id, p1.id]);
  });

  test("editing keeps the QR token (printed codes stay valid) and can move a table to another area", async () => {
    const { branchId, table } = await setup("A1");
    const patio = await createArea(branchId, { name: { en: "Patio" } });
    const updated = await updateTable(branchId, table.id, { areaId: patio.id, code: "P9", capacityMin: 2, capacityMax: 6 });
    expect(updated).toMatchObject({ areaId: patio.id, code: "P9", capacityMin: 2, capacityMax: 6, qrToken: table.qrToken });

    // 别家门店用自己的区域也改不动这张桌；用不属于它的区域则先被区域校验挡住。
    const other = await setup("Q1");
    expect(await updateTable(other.branchId, table.id, { areaId: other.area.id, code: "P9", capacityMax: 2 })).toBeNull();
    await expect(updateTable(other.branchId, table.id, { areaId: patio.id, code: "P9", capacityMax: 2 })).rejects.toBeInstanceOf(AreaNotFoundError);
    expect((await getTable(branchId, table.id))?.code).toBe("P9");
  });

  test("scanning: a token finds its table; rotating the token kills the old one; archived tables and junk tokens find nothing", async () => {
    const { branchId, table } = await setup();
    expect((await getTableByToken(table.qrToken))?.id).toBe(table.id);

    const rotated = await regenerateQrToken(branchId, table.id);
    expect(rotated?.qrToken).not.toBe(table.qrToken);
    expect(await getTableByToken(table.qrToken)).toBeNull();
    expect((await getTableByToken(rotated!.qrToken))?.id).toBe(table.id);
    expect(await regenerateQrToken(await makeBranch(), table.id)).toBeNull();

    await setTableActive(branchId, table.id, false);
    expect(await getTableByToken(rotated!.qrToken)).toBeNull();
    expect(await getTableByToken("")).toBeNull();
    expect(await getTableByToken("x".repeat(200))).toBeNull();
    expect(await getTableByToken("' OR 1=1 --")).toBeNull();
  });
});

describe("table blocks", () => {
  test("a block round-trips its half-open range and defaults", async () => {
    const { branchId, table } = await setup();
    const block = await createBlock({ tableId: table.id, start: at(19), end: at(21), source: "reservation", refId: 42 });
    expect(block).toMatchObject({ brandId: 1, tableId: table.id, source: "reservation", refId: 42, active: true });
    expect(block.during).toEqual({ start: at(19), end: at(21) });

    const walkIn = await createBlock({ tableId: table.id, start: at(21), end: at(22, 30), source: "walk_in" });
    expect(walkIn.refId).toBeNull();
    expect((await listBlocks(branchId, { start: at(0), end: at(23, 59) })).map((b) => b.id)).toEqual([block.id, walkIn.id]);
  });

  test("overlapping blocks on the same table are rejected; back-to-back and other tables are fine", async () => {
    const { branchId, area, table } = await setup();
    const other = await createTable(branchId, { areaId: area.id, code: "T2", capacityMax: 2 });
    const make = (tableId: number, start: Date, end: Date) => createBlock({ tableId, start, end, source: "walk_in" });
    await make(table.id, at(19), at(21));

    for (const [s, e] of [
      [at(20), at(22)], // 后半重叠
      [at(18), at(19, 30)], // 前半重叠
      [at(19, 30), at(20)], // 被包含
      [at(18), at(22)], // 包含
      [at(19), at(21)], // 完全相同
    ] as const)
      await expect(make(table.id, s, e)).rejects.toBeInstanceOf(TableSlotTakenError);

    await make(table.id, at(21), at(22)); // 首尾相接不算重叠
    await make(table.id, at(18), at(19));
    await make(other.id, at(19), at(21)); // 另一张桌互不影响
    expect(await listBlocks(branchId, { start: at(0), end: at(23, 59) })).toHaveLength(4);
  });

  test("releasing a block frees the slot immediately, keeps history, and is idempotent", async () => {
    const { branchId, table } = await setup();
    const range = { start: at(0), end: at(23, 59) };
    const first = await createBlock({ tableId: table.id, start: at(19), end: at(21), source: "reservation" });
    await expect(createBlock({ tableId: table.id, start: at(20), end: at(21, 30), source: "walk_in" })).rejects.toBeInstanceOf(TableSlotTakenError);

    expect(await releaseBlock(first.id)).toBe(true);
    expect(await releaseBlock(first.id)).toBe(true);
    expect(await releaseBlock(2_000_000_000)).toBe(false);
    expect(await listBlocks(branchId, range)).toEqual([]);
    expect(await listBlocks(branchId, range, { includeReleased: true })).toHaveLength(1);

    await createBlock({ tableId: table.id, start: at(20), end: at(21, 30), source: "walk_in" });
    // 释放的旧记录不会和新记录冲突，历史保留。
    expect(await listBlocks(branchId, range, { includeReleased: true })).toHaveLength(2);
  });

  test("listBlocks only returns blocks that intersect the range, within the branch", async () => {
    const { branchId, table } = await setup();
    const elsewhere = await setup("E1");
    await createBlock({ tableId: elsewhere.table.id, start: at(19), end: at(21), source: "walk_in" });
    const early = await createBlock({ tableId: table.id, start: at(12), end: at(14), source: "walk_in" });
    const late = await createBlock({ tableId: table.id, start: at(19), end: at(21), source: "walk_in" });

    expect((await listBlocks(branchId, { start: at(13), end: at(15) })).map((b) => b.id)).toEqual([early.id]);
    expect((await listBlocks(branchId, { start: at(14), end: at(19) })).map((b) => b.id)).toEqual([]); // 半开区间，边界不算
    expect((await listBlocks(branchId, { start: at(20), end: at(22) })).map((b) => b.id)).toEqual([late.id]);
  });

  test("invalid input is rejected before touching the database", async () => {
    const { table } = await setup();
    const make = (o: Record<string, unknown>) =>
      createBlock({ tableId: table.id, start: at(19), end: at(21), source: "walk_in", ...o } as Parameters<typeof createBlock>[0]);
    await expect(make({ end: at(19) })).rejects.toBeInstanceOf(ZodError); // 空区间
    await expect(make({ end: at(18) })).rejects.toBeInstanceOf(ZodError); // 倒过来
    await expect(make({ end: new Date(at(19).getTime() + 25 * 3600_000) })).rejects.toBeInstanceOf(ZodError); // 超过 24 小时
    await expect(make({ source: "teleport" })).rejects.toBeInstanceOf(ZodError);
    await expect(make({ start: new Date("nope") })).rejects.toBeInstanceOf(ZodError);
    await expect(make({ tableId: 0 })).rejects.toBeInstanceOf(ZodError);
  });

  test("blocking an unknown or archived table fails", async () => {
    const { branchId, table } = await setup();
    await expect(createBlock({ tableId: 2_000_000_000, start: at(19), end: at(21), source: "walk_in" })).rejects.toBeInstanceOf(TableNotFoundError);
    await setTableActive(branchId, table.id, false);
    await expect(createBlock({ tableId: table.id, start: at(19), end: at(21), source: "walk_in" })).rejects.toBeInstanceOf(TableNotFoundError);
  });

  test("a table with an unfinished block cannot be archived; after release, or once the block has ended, it can", async () => {
    const { branchId, table } = await setup();
    const block = await createBlock({ tableId: table.id, start: at(19), end: at(21), source: "reservation" });
    await expect(setTableActive(branchId, table.id, false)).rejects.toBeInstanceOf(TableHasUpcomingBlocksError);
    expect((await getTable(branchId, table.id))?.isActive).toBe(true);

    await releaseBlock(block.id);
    expect(await setTableActive(branchId, table.id, false)).toBe(true);

    // 已经结束的占用不挡归档。绕过 service 直接写一条过去的记录。
    const past = await setup("P1");
    await db.insert(tableBlocks).values({ tableId: past.table.id, during: { start: new Date("2020-01-01T10:00Z"), end: new Date("2020-01-01T12:00Z") }, source: "walk_in" });
    expect(await setTableActive(past.branchId, past.table.id, false)).toBe(true);
  });

  test("the database itself rejects malformed ranges and unknown sources (even bypassing the service)", async () => {
    const { table } = await setup();
    const insert = (during: unknown, source = "walk_in") =>
      pool.query("INSERT INTO table_blocks (table_id, during, source) VALUES ($1, $2::tstzrange, $3)", [table.id, during, source]).then(
        () => null,
        (e: DatabaseError) => e.code,
      );
    expect(await insert("empty")).toBe("23514");
    expect(await insert("[2035-06-15 19:00+00,)")).toBe("23514"); // 没有终点
    expect(await insert("(,2035-06-15 19:00+00)")).toBe("23514"); // 没有起点
    expect(await insert("[2035-06-15 19:00+00,2035-06-15 21:00+00]")).toBe("23514"); // 闭区间
    expect(await insert("[2035-06-15 19:00+00,2035-06-15 21:00+00)", "teleport")).toBe("23514");
    expect(await insert("[2035-06-15 19:00+00,2035-06-15 21:00+00)")).toBeNull();
  });
});

describe("composing with an outer transaction", () => {
  test("a clash inside the caller's transaction only rolls back that attempt; the caller can try another table and commit", async () => {
    const { branchId, area, table } = await setup();
    const spare = await createTable(branchId, { areaId: area.id, code: "T2", capacityMax: 2 });
    await createBlock({ tableId: table.id, start: at(19), end: at(21), source: "walk_in" });

    const winner = await db.transaction(async (tx) => {
      await expect(createBlock({ tableId: table.id, start: at(20), end: at(22), source: "reservation", refId: 7 }, tx)).rejects.toBeInstanceOf(TableSlotTakenError);
      return createBlock({ tableId: spare.id, start: at(20), end: at(22), source: "reservation", refId: 7 }, tx); // 同一个事务里换桌重试
    });
    expect(winner.tableId).toBe(spare.id);

    // 外层事务回滚时，占用一起回滚。
    await expect(
      db.transaction(async (tx) => {
        await createBlock({ tableId: spare.id, start: at(10), end: at(11), source: "walk_in" }, tx);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect((await listBlocks(branchId, { start: at(0), end: at(23, 59) })).map((b) => b.tableId).sort()).toEqual([table.id, spare.id].sort());
  });
});

describe("concurrency: two requests grab the same slot", () => {
  test("service level: 10 simultaneous overlapping requests on one table, exactly one wins", async () => {
    const { branchId, table } = await setup();
    // 起止时间各不相同但都和 19:00–21:00 重叠，互相之间也重叠。
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) => createBlock({ tableId: table.id, start: at(19, i), end: at(21, i), source: "reservation", refId: i + 1 })),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of results.filter((r) => r.status === "rejected")) expect(r.reason).toBeInstanceOf(TableSlotTakenError);
    expect(await listBlocks(branchId, { start: at(0), end: at(23, 59) })).toHaveLength(1);
  });

  test("two raw transactions: the later one waits, then gets 23P01 once the first commits", async () => {
    const { branchId, table } = await setup();
    const [a, b] = await Promise.all([pool.connect(), pool.connect()]);
    const insert = (c: typeof a, start: string, end: string) =>
      c.query("INSERT INTO table_blocks (table_id, during, source) VALUES ($1, tstzrange($2::timestamptz, $3::timestamptz), 'walk_in')", [table.id, start, end]);
    try {
      await a.query("BEGIN");
      await b.query("BEGIN");
      await insert(a, "2035-06-15 19:00+00", "2035-06-15 21:00+00");

      // b 的插入要等 a 的事务结束才能判定，所以此时还没有结果。
      let settled = false;
      const pending = insert(b, "2035-06-15 20:00+00", "2035-06-15 22:00+00").then(
        () => null,
        (e: DatabaseError) => e,
      );
      void pending.then(() => (settled = true));
      await new Promise((r) => setTimeout(r, 200));
      expect(settled).toBe(false);

      await a.query("COMMIT");
      expect((await pending)?.code).toBe("23P01");
      await b.query("ROLLBACK");
      expect(await listBlocks(branchId, { start: at(0), end: at(23, 59) })).toHaveLength(1);
    } finally {
      a.release();
      b.release();
    }
  });

  test("two raw transactions: if the first one rolls back, the waiting one succeeds (still exactly one winner)", async () => {
    const { branchId, table } = await setup();
    const [a, b] = await Promise.all([pool.connect(), pool.connect()]);
    const insert = (c: typeof a, start: string, end: string) =>
      c.query("INSERT INTO table_blocks (table_id, during, source) VALUES ($1, tstzrange($2::timestamptz, $3::timestamptz), 'walk_in')", [table.id, start, end]);
    try {
      await a.query("BEGIN");
      await b.query("BEGIN");
      await insert(a, "2035-06-15 19:00+00", "2035-06-15 21:00+00");
      const pending = insert(b, "2035-06-15 20:00+00", "2035-06-15 22:00+00");
      await new Promise((r) => setTimeout(r, 200));
      await a.query("ROLLBACK");
      await pending;
      await b.query("COMMIT");
      const blocks = await listBlocks(branchId, { start: at(0), end: at(23, 59) });
      expect(blocks).toHaveLength(1);
      expect(blocks[0]?.during).toEqual({ start: at(20), end: at(22) });
    } finally {
      a.release();
      b.release();
    }
  });

  test("a block request racing an in-flight archive is refused instead of slipping through", async () => {
    const { branchId, table } = await setup();
    const archiver = await pool.connect();
    try {
      await archiver.query("BEGIN");
      await archiver.query("UPDATE dining_tables SET is_active = false WHERE id = $1", [table.id]); // 归档进行中，未提交

      let settled = false;
      const attempt = createBlock({ tableId: table.id, start: at(19), end: at(21), source: "reservation" }).then(
        () => null,
        (e: unknown) => e,
      );
      void attempt.then(() => (settled = true));
      await new Promise((r) => setTimeout(r, 200));
      expect(settled).toBe(false); // 在等归档事务的行锁

      await archiver.query("COMMIT");
      expect(await attempt).toBeInstanceOf(TableNotFoundError);
      expect(await listBlocks(branchId, { start: at(0), end: at(23, 59) })).toEqual([]);
    } finally {
      archiver.release();
    }
  });
});

describe("floor plan positions", () => {
  const pos = (t: { posX: number | null; posY: number | null }) => (t.posX === null ? null : { x: t.posX, y: t.posY });

  test("new tables are placed on the first free spot, one after another, without overlapping", async () => {
    const { branchId, area, table } = await setup("A1");
    expect(pos(table)).toEqual({ x: 0, y: 0 });
    const second = await createTable(branchId, { areaId: area.id, code: "A2", capacityMax: 4 });
    expect(pos(second)).toEqual({ x: TABLE_SPAN, y: 0 });
    // 另一个区域有自己的图，从左上角开始
    const patio = await createArea(branchId, { name: { en: "Patio" } });
    expect(pos(await createTable(branchId, { areaId: patio.id, code: "P1", capacityMax: 2 }))).toEqual({ x: 0, y: 0 });
  });

  test("moving: free cell works; overlapping, out of bounds and fractional positions are refused and change nothing", async () => {
    const { branchId, area, table } = await setup("A1");
    const other = await createTable(branchId, { areaId: area.id, code: "A2", capacityMax: 2 }); // (2,0)

    expect(pos((await moveTable(branchId, table.id, { x: 5, y: 3 }))!)).toEqual({ x: 5, y: 3 });
    expect(pos((await moveTable(branchId, table.id, { x: 5, y: 3 }))!)).toEqual({ x: 5, y: 3 }); // 原地不动也行（不和自己冲突）
    expect(pos((await moveTable(branchId, table.id, { x: 6, y: 3 }))!)).toEqual({ x: 6, y: 3 }); // 往右挪一格，和自己原来的位置有重叠没关系

    await expect(moveTable(branchId, table.id, { x: 3, y: 1 })).rejects.toBeInstanceOf(TableSpotInvalidError); // 压住 A2
    await expect(moveTable(branchId, table.id, { x: GRID_COLS - 1, y: 0 })).rejects.toBeInstanceOf(TableSpotInvalidError);
    await expect(moveTable(branchId, table.id, { x: 0, y: GRID_ROWS })).rejects.toBeInstanceOf(TableSpotInvalidError);
    await expect(moveTable(branchId, table.id, { x: -1, y: 0 })).rejects.toBeInstanceOf(TableSpotInvalidError);
    await expect(moveTable(branchId, table.id, { x: 1.5, y: 0 })).rejects.toBeInstanceOf(TableSpotInvalidError);
    expect(pos((await getTable(branchId, table.id))!)).toEqual({ x: 6, y: 3 });

    // 紧挨着（边贴边）可以
    expect((await moveTable(branchId, table.id, { x: 4, y: 0 }))?.posX).toBe(4);
    expect(pos((await getTable(branchId, other.id))!)).toEqual({ x: 2, y: 0 });
  });

  test("moving is scoped to the branch and to active tables", async () => {
    const { branchId, table } = await setup("A1");
    expect(await moveTable(await makeBranch(), table.id, { x: 8, y: 8 })).toBeNull(); // 别家门店挪不动
    expect(await moveTable(branchId, 2_000_000_000, { x: 8, y: 8 })).toBeNull();
    await setTableActive(branchId, table.id, false);
    expect(await moveTable(branchId, table.id, { x: 8, y: 8 })).toBeNull(); // 归档的桌不在图上
  });

  test("archiving frees the spot, restoring takes the first free one, and restoring an active table moves nothing", async () => {
    const { branchId, area, table } = await setup("A1");
    const second = await createTable(branchId, { areaId: area.id, code: "A2", capacityMax: 2 });
    await setTableActive(branchId, table.id, false);
    expect((await getTable(branchId, table.id))?.posX).toBeNull();
    expect(pos((await createTable(branchId, { areaId: area.id, code: "A3", capacityMax: 2 }))!)).toEqual({ x: 0, y: 0 }); // 空出来的位置被新桌用上

    await setTableActive(branchId, table.id, false); // 重复归档：不报错
    expect(await setTableActive(branchId, table.id, true)).toBe(true); // A1 恢复：0,0 和 2,0 都有人，排到 4,0
    expect(pos((await getTable(branchId, table.id))!)).toEqual({ x: 4, y: 0 });
    await setTableActive(branchId, second.id, true); // 已经在用：位置不变
    expect(pos((await getTable(branchId, second.id))!)).toEqual({ x: 2, y: 0 });
  });

  test("changing the area re-places the table on the new area's plan; editing in place keeps the position", async () => {
    const { branchId, area, table } = await setup("A1");
    const patio = await createArea(branchId, { name: { en: "Patio" } });
    await createTable(branchId, { areaId: patio.id, code: "P1", capacityMax: 2 }); // 占住 patio 的 0,0
    await moveTable(branchId, table.id, { x: 10, y: 6 });

    expect(pos((await updateTable(branchId, table.id, { areaId: area.id, code: "A1x", capacityMax: 6 }))!)).toEqual({ x: 10, y: 6 });
    const moved = await updateTable(branchId, table.id, { areaId: patio.id, code: "A1x", capacityMax: 6 });
    expect(pos(moved!)).toEqual({ x: 2, y: 0 });
    await expect(updateTable(branchId, table.id, { areaId: 2_000_000_000, code: "A1x", capacityMax: 6 })).rejects.toBeInstanceOf(AreaNotFoundError);
  });

  test("a full plan leaves new tables unplaced; placeTable fails until a spot frees up", async () => {
    const branchId = await makeBranch();
    const area = await createArea(branchId, { name: { en: "Hall" } });
    const capacity = (GRID_COLS / TABLE_SPAN) * (GRID_ROWS / TABLE_SPAN);
    for (let i = 0; i < capacity; i++) await createTable(branchId, { areaId: area.id, code: `T${i}`, capacityMax: 2 });
    const extra = await createTable(branchId, { areaId: area.id, code: "EXTRA", capacityMax: 2 });
    expect(extra.posX).toBeNull(); // 还是建出来了，只是没位置
    await expect(placeTable(branchId, extra.id)).rejects.toBeInstanceOf(LayoutFullError);

    const first = (await listTables(branchId)).find((t) => t.code === "T0")!;
    await setTableActive(branchId, first.id, false);
    expect(pos((await placeTable(branchId, extra.id))!)).toEqual({ x: 0, y: 0 });
    expect(pos((await placeTable(branchId, extra.id))!)).toEqual({ x: 0, y: 0 }); // 已经摆好：原样返回
  });

  test("racing moves onto the same cell: exactly one wins", async () => {
    const branchId = await makeBranch();
    const area = await createArea(branchId, { name: { en: "Hall" } });
    const tables = [];
    for (let i = 0; i < 6; i++) tables.push(await createTable(branchId, { areaId: area.id, code: `R${i}`, capacityMax: 2 }));
    const results = await Promise.allSettled(tables.map((t) => moveTable(branchId, t.id, { x: 12, y: 8 })));
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((r) => r.status === "rejected" && r.reason instanceof TableSpotInvalidError)).toHaveLength(5);
  });

  test("restoring a table while its area changes concurrently places it on a free spot in the new area, never overlapping", async () => {
    const { branchId, area, table } = await setup("A1");
    const patio = await createArea(branchId, { name: { en: "Patio" } });
    await createTable(branchId, { areaId: patio.id, code: "P1", capacityMax: 2 }); // 占住 patio 的 (0,0)
    await setTableActive(branchId, table.id, false); // A1 归档时还在 Hall（Hall 里 0,0 现在是空的）

    // 锁住 Hall，让 restore 探测到 Hall 后停在 lockArea(Hall)，期间把 A1 换到 Patio。
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const holding = new Promise<void>((resolve) => (locked = resolve));
    const holder = db.transaction(async (tx) => {
      await tx.select({ id: diningAreas.id }).from(diningAreas).where(eq(diningAreas.id, area.id)).for("update");
      locked();
      await gate;
    });
    await holding;

    const restoring = setTableActive(branchId, table.id, true);
    await new Promise((r) => setTimeout(r, 150));
    // 归档的桌服务层改不了区域；这里直接改库，模拟「恢复、换区、又归档」赶在加锁之前完成。
    await db.update(diningTables).set({ areaId: patio.id }).where(eq(diningTables.id, table.id));
    release();
    await holder;

    expect(await restoring).toBe(true);
    const restored = (await getTable(branchId, table.id))!;
    expect(restored.areaId).toBe(patio.id);
    expect(pos(restored)).toEqual({ x: 2, y: 0 }); // 不压住 P1 的 (0,0)
  });

  test("an archived table can't be edited, with or without the opened snapshot", async () => {
    const { branchId, area, table } = await setup("A1");
    await setTableActive(branchId, table.id, false);
    await expect(updateTable(branchId, table.id, { areaId: area.id, code: "Z9", capacityMax: 8 })).rejects.toBeInstanceOf(TableArchivedError);
    expect(await getTable(branchId, table.id)).toMatchObject({ code: "A1" });
  });

  test("the database refuses positions outside the plan or a half-set position, even around the service", async () => {
    const { table } = await setup("A1");
    const set = (sqlText: string) => pool.query(`UPDATE dining_tables SET ${sqlText} WHERE id = ${table.id}`);
    await expect(set("pos_x = 19, pos_y = 0")).rejects.toMatchObject({ code: "23514" });
    await expect(set("pos_x = 0, pos_y = 11")).rejects.toMatchObject({ code: "23514" });
    await expect(set("pos_x = 3, pos_y = NULL")).rejects.toMatchObject({ code: "23514" });
  });
});

describe("sort order under concurrency", () => {
  test("areas created at the same moment get different numbers", async () => {
    const branchId = await makeBranch();
    const areas = await Promise.all(Array.from({ length: 6 }, (_, i) => createArea(branchId, { name: { en: `Room ${i}` } })));
    expect(areas.map((a) => a.sortOrder).sort()).toEqual([0, 1, 2, 3, 4, 5]);
  });
});
