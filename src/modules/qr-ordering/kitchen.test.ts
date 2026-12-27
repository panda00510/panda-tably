import { readdirSync, readFileSync } from "node:fs";
import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试造门店数据
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { menuCategories, menuItems } from "@/modules/hq-menu/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createArea, createTable } from "@/modules/branch-tables";
import { createCategory, createItem } from "@/modules/hq-menu";
import { addCartLine, listOrders, submitCart } from "./cart";
import { listKitchenTickets, listUnservedBatches, markBatchServed, markLineServed, undoBatchServed, undoLineServed } from "./kitchen";
import { applyLine, applyServed, applyUndo, ageLevel } from "./kitchen-types";
import { orderBatches, orderLines, tableSessions } from "./schema";
import { closeSession, openTable } from "./service";

// 测试库在各测试文件间共享：只看、只删自己建的数据。
const suffix = Math.random().toString(36).slice(2, 8);
const branchIds: number[] = [];
let categoryId = 0;
let rice = 0;
let tea = 0;
let n = 0;
const key = () => `kt-${suffix}-${n++}`;

beforeAll(async () => {
  categoryId = (await createCategory({ name: { en: `Kitchen test ${suffix}` } })).id;
  rice = (await createItem({ categoryId, name: { en: "Rice", zh: "饭" }, priceCents: 680 })).id;
  tea = (await createItem({ categoryId, name: { en: "Tea" }, priceCents: 200 })).id;
});

afterAll(async () => {
  if (branchIds.length) {
    const sessions = await db.select({ id: tableSessions.id }).from(tableSessions).where(inArray(tableSessions.branchId, branchIds));
    if (sessions.length) await db.delete(orderBatches).where(inArray(orderBatches.sessionId, sessions.map((s) => s.id)));
    await db.delete(tableSessions).where(inArray(tableSessions.branchId, branchIds));
    const tables = await db.select({ id: diningTables.id }).from(diningTables).where(inArray(diningTables.branchId, branchIds));
    if (tables.length) await db.delete(tableBlocks).where(inArray(tableBlocks.tableId, tables.map((t) => t.id)));
    await db.delete(diningTables).where(inArray(diningTables.branchId, branchIds));
    await db.delete(branches).where(inArray(branches.id, branchIds));
  }
  await db.delete(menuItems).where(eq(menuItems.categoryId, categoryId));
  await db.delete(menuCategories).where(eq(menuCategories.id, categoryId));
  await pool.end();
});

async function newBranch() {
  const [b] = await db
    .insert(branches)
    .values({ slug: `kit-${suffix}-${branchIds.length}`, name: { en: "Kitchen test" } })
    .returning();
  branchIds.push(b!.id);
  return { branchId: b!.id, area: await createArea(b!.id, { name: { en: "Hall" } }) };
}

/** 一家店里开一桌并下一单（可指定菜），返回批次 id。 */
async function order(branchId: number, areaId: number, code: string, items: { itemId: number; quantity?: number; note?: string }[] = [{ itemId: rice }]) {
  const table = await createTable(branchId, { areaId, code, capacityMax: 4 });
  const session = await openTable(branchId, { tableId: table.id });
  let cart = await addCartLine(session.id, { ...items[0]!, clientKey: key() });
  for (const i of items.slice(1)) cart = await addCartLine(session.id, { ...i, clientKey: key() });
  const sent = await submitCart(session.id, { expectedVersion: cart.version, idempotencyKey: key() });
  if (!sent.ok) throw new Error("submit failed");
  const [batch] = await listOrders(session.id);
  return { session, table, batchId: batch!.id };
}

describe("listKitchenTickets", () => {
  test("lists open batches oldest first with table code, seq and the multilingual snapshot", async () => {
    const { branchId, area } = await newBranch();
    const a = await order(branchId, area.id, "K1", [{ itemId: rice, quantity: 2, note: "no onion" }, { itemId: tea }]);
    const b = await order(branchId, area.id, "K2");
    // 同一桌再下一单：第 2 批
    const cart = await addCartLine(a.session.id, { itemId: tea, clientKey: key() });
    await submitCart(a.session.id, { expectedVersion: cart.version, idempotencyKey: key() });

    const { open, served, now } = await listKitchenTickets(branchId);
    expect(served).toEqual([]);
    expect(typeof now).toBe("number");
    expect(open.map((t) => [t.tableCode, t.seq])).toEqual([["K1", 1], ["K2", 1], ["K1", 2]]);
    expect(open[0]).toMatchObject({ id: a.batchId, tableId: a.table.id, servedAt: null });
    expect(open[0]!.lines).toMatchObject([
      { name: { en: "Rice", zh: "饭" }, quantity: 2, note: "no onion" },
      { name: { en: "Tea" }, quantity: 1, note: null },
    ]);
    expect(open[1]!.id).toBe(b.batchId);
  });

  test("never shows another branch's tickets", async () => {
    const one = await newBranch();
    const two = await newBranch();
    const a = await order(one.branchId, one.area.id, "A1");
    const b = await order(two.branchId, two.area.id, "B1");
    expect((await listKitchenTickets(one.branchId)).open.map((t) => t.id)).toEqual([a.batchId]);
    expect((await listKitchenTickets(two.branchId)).open.map((t) => t.id)).toEqual([b.batchId]);
  });

  test("tickets of a closed table drop off the list", async () => {
    const { branchId, area } = await newBranch();
    const a = await order(branchId, area.id, "C1");
    await order(branchId, area.id, "C2");
    await closeSession(branchId, a.session.id);
    expect((await listKitchenTickets(branchId)).open.map((t) => t.tableCode)).toEqual(["C2"]);
  });

  test("recently served: only the last 30 minutes, newest first", async () => {
    const { branchId, area } = await newBranch();
    const a = await order(branchId, area.id, "R1");
    const b = await order(branchId, area.id, "R2");
    const c = await order(branchId, area.id, "R3");
    const t0 = new Date();
    await markBatchServed(branchId, a.batchId, new Date(t0.getTime() - 31 * 60_000)); // 太久，不显示
    await markBatchServed(branchId, b.batchId, new Date(t0.getTime() - 10 * 60_000));
    await markBatchServed(branchId, c.batchId, new Date(t0.getTime() - 2 * 60_000));
    const { open, served } = await listKitchenTickets(branchId, t0);
    expect(open).toEqual([]);
    expect(served.map((t) => t.tableCode)).toEqual(["R3", "R2"]);
    expect(served[0]!.servedAt).toBe(t0.getTime() - 2 * 60_000);
  });
});

describe("markBatchServed / undoBatchServed", () => {
  test("mark moves the ticket to served; marking again is a no-op", async () => {
    const { branchId, area } = await newBranch();
    const a = await order(branchId, area.id, "M1");
    expect(await markBatchServed(branchId, a.batchId)).toEqual({ ok: true, changed: true });
    expect(await markBatchServed(branchId, a.batchId)).toEqual({ ok: true, changed: false });
    const state = await listKitchenTickets(branchId);
    expect(state.open).toEqual([]);
    expect(state.served.map((t) => t.id)).toEqual([a.batchId]);
    // 食客「已点」读的就是这个状态
    expect((await listOrders(a.session.id))[0]).toMatchObject({ status: "served" });
  });

  test("concurrent marks produce exactly one state change", async () => {
    const { branchId, area } = await newBranch();
    const a = await order(branchId, area.id, "X1");
    const results = await Promise.all(Array.from({ length: 8 }, () => markBatchServed(branchId, a.batchId)));
    expect(results.filter((r) => r.ok && r.changed)).toHaveLength(1);
    expect(results.every((r) => r.ok)).toBe(true);
    const [row] = await db.select().from(orderBatches).where(eq(orderBatches.id, a.batchId));
    expect(row).toMatchObject({ status: "served" });
    expect(row!.servedAt).toBeInstanceOf(Date);
  });

  test("undo puts the ticket back (keeping its place in line); undo twice is a no-op", async () => {
    const { branchId, area } = await newBranch();
    const a = await order(branchId, area.id, "U1");
    const b = await order(branchId, area.id, "U2");
    await markBatchServed(branchId, a.batchId);
    expect(await undoBatchServed(branchId, a.batchId)).toEqual({ ok: true, changed: true });
    expect(await undoBatchServed(branchId, a.batchId)).toEqual({ ok: true, changed: false });
    const { open, served } = await listKitchenTickets(branchId);
    expect(open.map((t) => t.id)).toEqual([a.batchId, b.batchId]); // 仍按下单先后：U1 在 U2 前面
    expect(served).toEqual([]);
    const [row] = await db.select().from(orderBatches).where(eq(orderBatches.id, a.batchId));
    expect(row).toMatchObject({ status: "submitted", servedAt: null });
  });

  test("concurrent mark and undo never leave status and served_at out of step", async () => {
    const { branchId, area } = await newBranch();
    const a = await order(branchId, area.id, "Z1");
    for (let i = 0; i < 10; i++) await Promise.all([markBatchServed(branchId, a.batchId), undoBatchServed(branchId, a.batchId), markBatchServed(branchId, a.batchId)]);
    const [row] = await db.select().from(orderBatches).where(eq(orderBatches.id, a.batchId));
    expect(row!.status === "served").toBe(row!.servedAt !== null); // 数据库 check 也兜着
  });

  test("another branch's batch is 'not found' and stays untouched", async () => {
    const one = await newBranch();
    const two = await newBranch();
    const a = await order(one.branchId, one.area.id, "F1");
    expect(await markBatchServed(two.branchId, a.batchId)).toEqual({ ok: false, reason: "not_found" });
    expect(await undoBatchServed(two.branchId, a.batchId)).toEqual({ ok: false, reason: "not_found" });
    expect(await markBatchServed(one.branchId, 2_000_000_000)).toEqual({ ok: false, reason: "not_found" });
    expect((await listKitchenTickets(one.branchId)).open).toHaveLength(1);
  });

  test("undo is refused once the table is closed", async () => {
    const { branchId, area } = await newBranch();
    const a = await order(branchId, area.id, "D1");
    await markBatchServed(branchId, a.batchId);
    await closeSession(branchId, a.session.id);
    expect(await undoBatchServed(branchId, a.batchId)).toEqual({ ok: false, reason: "session_closed" });
    expect(await markBatchServed(branchId, a.batchId)).toEqual({ ok: true, changed: false }); // 已出的重发仍幂等
    const [row] = await db.select().from(orderBatches).where(eq(orderBatches.id, a.batchId));
    expect(row!.status).toBe("served");
  });

  test("marking a batch served is refused once the table is closed", async () => {
    const { branchId, area } = await newBranch();
    const a = await order(branchId, area.id, "D2");
    await closeSession(branchId, a.session.id);
    expect(await markBatchServed(branchId, a.batchId)).toEqual({ ok: false, reason: "session_closed" });
    const [row] = await db.select().from(orderBatches).where(eq(orderBatches.id, a.batchId));
    expect(row).toMatchObject({ status: "submitted", servedAt: null });
  });
});

/** 一张两道菜的票（饭 ×2 + 茶），返回行 id。 */
async function twoLines(code: string) {
  const { branchId, area } = await newBranch();
  const a = await order(branchId, area.id, code, [{ itemId: rice, quantity: 2 }, { itemId: tea }]);
  const [ticket] = (await listKitchenTickets(branchId)).open;
  return { branchId, ...a, first: ticket!.lines[0]!.id, second: ticket!.lines[1]!.id };
}
const batchRow = async (id: number) => (await db.select().from(orderBatches).where(eq(orderBatches.id, id)))[0]!;
const lineRows = (id: number) => db.select().from(orderLines).where(eq(orderLines.batchId, id)).orderBy(orderLines.id);

describe("per-dish done (D32)", () => {
  test("one dish done keeps the ticket open; the last one serves it; unserved lists follow the lines", async () => {
    const t = await twoLines("P1");
    expect(await markLineServed(t.branchId, t.first)).toEqual({ ok: true, changed: true });
    expect(await batchRow(t.batchId)).toMatchObject({ status: "submitted", servedAt: null });
    const { open } = await listKitchenTickets(t.branchId);
    expect(open[0]!.lines.map((l) => l.servedAt !== null)).toEqual([true, false]);
    // 关台 / 结账提醒只列还没出的菜
    expect(await listUnservedBatches(t.branchId, t.session.id)).toMatchObject([{ id: t.batchId, seq: 1, lines: [{ quantity: 1, name: { en: "Tea" } }] }]);

    const at = new Date();
    await markLineServed(t.branchId, t.second, at);
    expect(await batchRow(t.batchId)).toMatchObject({ status: "served", servedAt: at });
    expect(await listUnservedBatches(t.branchId, t.session.id)).toEqual([]);
    expect((await listKitchenTickets(t.branchId)).served.map((x) => x.id)).toEqual([t.batchId]);
  });

  test("the same dish tapped by two people, or retried after a lost response, changes once", async () => {
    const t = await twoLines("P2");
    const results = await Promise.all(Array.from({ length: 6 }, () => markLineServed(t.branchId, t.first)));
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.filter((r) => r.ok && r.changed)).toHaveLength(1);
    const [before] = await lineRows(t.batchId);
    expect(await markLineServed(t.branchId, t.first, new Date(Date.now() + 60_000))).toEqual({ ok: true, changed: false });
    expect((await lineRows(t.batchId))[0]!.servedAt).toEqual(before!.servedAt);
  });

  test("dish-done racing ticket-done always ends served, with status and lines in step", async () => {
    for (let i = 0; i < 5; i++) {
      const t = await twoLines(`R${i}`);
      const results = await Promise.all([markLineServed(t.branchId, t.first), markBatchServed(t.branchId, t.batchId), markLineServed(t.branchId, t.second)]);
      expect(results.every((r) => r.ok)).toBe(true);
      expect(await batchRow(t.batchId)).toMatchObject({ status: "served" });
      expect((await lineRows(t.batchId)).every((l) => l.servedAt !== null)).toBe(true);
    }
  });

  test("two dishes finished at the same moment serve the ticket", async () => {
    const t = await twoLines("P3");
    await Promise.all([markLineServed(t.branchId, t.first), markLineServed(t.branchId, t.second)]);
    expect(await batchRow(t.batchId)).toMatchObject({ status: "served" });
  });

  test("undoing one dish reopens the ticket; undo twice is a no-op", async () => {
    const t = await twoLines("P4");
    await markBatchServed(t.branchId, t.batchId);
    expect(await undoLineServed(t.branchId, t.first)).toEqual({ ok: true, changed: true });
    expect(await undoLineServed(t.branchId, t.first)).toEqual({ ok: true, changed: false });
    expect(await batchRow(t.batchId)).toMatchObject({ status: "submitted", servedAt: null });
    expect((await lineRows(t.batchId)).map((l) => l.servedAt !== null)).toEqual([false, true]);
  });

  test("undoing the ticket only takes back the step that completed it", async () => {
    const t = await twoLines("P5");
    await markLineServed(t.branchId, t.first, new Date(Date.now() - 5 * 60_000));
    await markBatchServed(t.branchId, t.batchId);
    await undoBatchServed(t.branchId, t.batchId);
    expect((await lineRows(t.batchId)).map((l) => l.servedAt !== null)).toEqual([true, false]);
  });

  test("another branch's line, or a bogus id, is 'not found'", async () => {
    const t = await twoLines("P6");
    const other = await newBranch();
    expect(await markLineServed(other.branchId, t.first)).toEqual({ ok: false, reason: "not_found" });
    expect(await undoLineServed(other.branchId, t.first)).toEqual({ ok: false, reason: "not_found" });
    expect(await markLineServed(t.branchId, 2_000_000_000)).toEqual({ ok: false, reason: "not_found" });
    expect((await lineRows(t.batchId))[0]!.servedAt).toBeNull();
  });

  test("once the table is closed a dish can't be put back or newly marked served", async () => {
    const t = await twoLines("P7");
    await markLineServed(t.branchId, t.first);
    await closeSession(t.branchId, t.session.id);
    expect(await undoLineServed(t.branchId, t.first)).toEqual({ ok: false, reason: "session_closed" });
    expect(await markLineServed(t.branchId, t.first)).toEqual({ ok: true, changed: false }); // 已出的重发仍幂等
    expect(await markLineServed(t.branchId, t.second)).toEqual({ ok: false, reason: "session_closed" });
    const rows = await lineRows(t.batchId);
    expect(rows[0]!.servedAt).not.toBeNull();
    expect(rows[1]!.servedAt).toBeNull();
  });

  test("migration: tickets served before per-dish existed have all their lines served, others none", async () => {
    const served = await twoLines("G1");
    const open = await twoLines("G2");
    const file = readdirSync("drizzle").find((f) => f.endsWith("_order_line_served.sql"))!;
    const backfill = readFileSync(`drizzle/${file}`, "utf8").split("--> statement-breakpoint")[1]!;
    const rollback = new Error("rollback");
    // 在事务里造「迁移前」的数据、跑迁移里的回填语句、检查，然后回滚：不影响同时跑的其他测试。
    await expect(
      db.transaction(async (tx) => {
        const at = new Date("2026-12-01T12:34:56.000Z");
        await tx.update(orderBatches).set({ status: "served", servedAt: at }).where(eq(orderBatches.id, served.batchId));
        await tx.execute(sql.raw(backfill));
        const rows = await tx.select().from(orderLines).where(inArray(orderLines.batchId, [served.batchId, open.batchId]));
        expect(rows.filter((r) => r.batchId === served.batchId).map((r) => r.servedAt)).toEqual([at, at]);
        expect(rows.filter((r) => r.batchId === open.batchId).map((r) => r.servedAt)).toEqual([null, null]);
        throw rollback;
      }),
    ).rejects.toBe(rollback);
  });
});

describe("optimistic helpers", () => {
  const line = (id: number, servedAt: number | null = null) => ({ id, name: { en: "x" }, options: [], quantity: 1, cancelled: 0, unseen: null, note: null, servedAt });
  const ticket = (id: number, createdAt: number) => ({ id, seq: 1, tableId: 1, tableCode: `T${id}`, createdAt, servedAt: null, lines: [line(id * 10), line(id * 10 + 1)] });
  const state = { now: 1000, open: [ticket(1, 100), ticket(2, 200), ticket(3, 300)], served: [] };

  test("applyServed moves a ticket to the front of served; unknown ids change nothing", () => {
    const s = applyServed(state, 2, 999);
    expect(s.open.map((t) => t.id)).toEqual([1, 3]);
    expect(s.served[0]).toMatchObject({ id: 2, servedAt: 999 });
    expect(applyServed(state, 42, 1)).toBe(state);
  });

  test("applyUndo reinserts by order time, and is the inverse of applyServed", () => {
    const back = applyUndo(applyServed(state, 2, 999), 2);
    expect(back.open.map((t) => t.id)).toEqual([1, 2, 3]);
    expect(back.served).toEqual([]);
    expect(applyUndo(state, 42)).toBe(state);
  });

  test("applyLine: the ticket moves only when the last dish is done, and comes back when one is undone", () => {
    const one = applyLine(state, 10, true, 500);
    expect(one.open.map((t) => t.id)).toEqual([1, 2, 3]);
    expect(one.served).toEqual([]);
    const both = applyLine(one, 11, true, 600);
    expect(both.served[0]).toMatchObject({ id: 1, servedAt: 600 });
    // 整票撤销只撤回最后那一下
    expect(applyUndo(both, 1).open[0]!.lines.map((l) => l.servedAt)).toEqual([500, null]);
    const reopened = applyLine(both, 10, false, 700);
    expect(reopened.open.map((t) => t.id)).toEqual([1, 2, 3]);
    expect(reopened.served).toEqual([]);
    expect(applyLine(state, 999, true, 1)).toBe(state);
  });

  test("ageLevel switches at 10 and 20 minutes", () => {
    const m = 60_000;
    expect([0, 9.9 * m, 10 * m, 19.9 * m, 20 * m, 60 * m].map(ageLevel)).toEqual(["fresh", "fresh", "warn", "warn", "late", "late"]);
  });
});
