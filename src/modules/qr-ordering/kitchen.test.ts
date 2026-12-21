import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试造门店数据
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { menuCategories, menuItems } from "@/modules/hq-menu/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createArea, createTable } from "@/modules/branch-tables";
import { createCategory, createItem } from "@/modules/hq-menu";
import { addCartLine, listOrders, submitCart } from "./cart";
import { listKitchenTickets, markBatchServed, undoBatchServed } from "./kitchen";
import { applyServed, applyUndo, ageLevel } from "./kitchen-types";
import { orderBatches, tableSessions } from "./schema";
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
    const [row] = await db.select().from(orderBatches).where(eq(orderBatches.id, a.batchId));
    expect(row!.status).toBe("served");
  });
});

describe("optimistic helpers", () => {
  const ticket = (id: number, createdAt: number) => ({ id, seq: 1, tableId: 1, tableCode: `T${id}`, createdAt, servedAt: null, lines: [] });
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

  test("ageLevel switches at 10 and 20 minutes", () => {
    const m = 60_000;
    expect([0, 9.9 * m, 10 * m, 19.9 * m, 20 * m, 60 * m].map(ageLevel)).toEqual(["fresh", "fresh", "warn", "warn", "late", "late"]);
  });
});
