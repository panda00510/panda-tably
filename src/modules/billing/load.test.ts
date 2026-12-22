// 并发压力（M8.1）：同时到达的请求远多于连接池（默认 10 个连接）时，每一个都要做完，不能互相等连接。
// 改这些用例前注意：准备数据是一个一个做的，只有被测的那一批是同时发出的。
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { createArea, createTable } from "@/modules/branch-tables";
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createBranch, replaceWeeklyHours } from "@/modules/branches";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createCategory, createItem } from "@/modules/hq-menu";
import { menuCategories, menuItems } from "@/modules/hq-menu/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { addCartLine, openTable, submitCart } from "@/modules/qr-ordering";
import { orderBatches, tableSessions } from "@/modules/qr-ordering/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createReservation, DEFAULT_BOOKING_RULES, updateBookingRules } from "@/modules/reservation";
import { bills } from "./schema";
import { closeWithoutPayment, markBillPaid, seedDefaultTaxRules } from "./index";

const N = 30;
const suffix = Math.random().toString(36).slice(2, 8);
const NOW = new Date("2026-12-14T12:00:00+08:00"); // 周一
const DINNER = new Date("2026-12-18T19:00:00+08:00"); // 周五
const phoneBase = 80_000_000 + Math.floor(Math.random() * 9_000_000);
let branchId = 0;
let categoryId = 0;
let dish = 0;
let n = 0;
const key = () => `load-${suffix}-${n++}`;

const sessionIds: number[] = [];

beforeAll(async () => {
  categoryId = (await createCategory({ name: { en: `Load ${suffix}` } })).id;
  dish = (await createItem({ categoryId, name: { en: "Rice" }, priceCents: 500 })).id;
  branchId = (await createBranch({ slug: `load-${suffix}`, name: { en: "Load test", zh: "压力测试" } })).id;
  await seedDefaultTaxRules(branchId);
  await replaceWeeklyHours(branchId, [{ weekday: 5, opensAt: "18:00", closesAt: "22:00" }]);
  await updateBookingRules(branchId, { ...DEFAULT_BOOKING_RULES, minLeadMinutes: 0 });
  const area = await createArea(branchId, { name: { en: "Hall" } });
  // 前 N 张桌有人在吃（已下单、等结账 / 加菜），后 N 张桌留给订座和开台。
  for (let i = 0; i < 2 * N; i++) {
    const table = await createTable(branchId, { areaId: area.id, code: `L${i}`, capacityMax: 4 });
    if (i >= N) continue;
    const session = await openTable(branchId, { tableId: table.id });
    sessionIds.push(session.id);
    const cart = await addCartLine(session.id, { itemId: dish, clientKey: key() });
    await submitCart(session.id, { expectedVersion: cart.version, idempotencyKey: key() });
  }
}, 30_000);

afterAll(async () => {
  await db.delete(bills).where(eq(bills.branchId, branchId));
  const sessions = await db.select({ id: tableSessions.id }).from(tableSessions).where(eq(tableSessions.branchId, branchId));
  await db.delete(orderBatches).where(inArray(orderBatches.sessionId, sessions.map((s) => s.id)));
  await db.delete(tableSessions).where(eq(tableSessions.branchId, branchId));
  const tables = await db.select({ id: diningTables.id }).from(diningTables).where(eq(diningTables.branchId, branchId));
  await db.delete(tableBlocks).where(inArray(tableBlocks.tableId, tables.map((t) => t.id)));
  await db.delete(diningTables).where(eq(diningTables.branchId, branchId));
  await db.delete(branches).where(eq(branches.id, branchId));
  await db.delete(menuItems).where(eq(menuItems.categoryId, categoryId));
  await db.delete(menuCategories).where(eq(menuCategories.id, categoryId));
  await pool.end();
});

describe("closing a table without payment while a guest is ordering", () => {
  test("an order is never accepted on a table that was closed as 'nothing to pay'", async () => {
    const tables = await db.select({ id: diningTables.id }).from(diningTables).where(eq(diningTables.branchId, branchId)).orderBy(diningTables.id).offset(N).limit(8);
    for (const [i, table] of tables.entries()) {
      const session = await openTable(branchId, { tableId: table.id });
      const cart = await addCartLine(session.id, { itemId: dish, clientKey: key() });
      const submit = () => submitCart(session.id, { expectedVersion: cart.version, idempotencyKey: key() }).then((r) => r.ok, () => false);
      const close = () => closeWithoutPayment(branchId, session.id);
      // 两种发出顺序都试。结果只能是二选一：单下成了、关台被拦；或者关台成了、下单被拒。
      const [a, b] = await Promise.all(i % 2 ? [submit(), close()] : [close(), submit()]);
      expect([a, b].filter(Boolean)).toHaveLength(1);
    }
  });
});

describe("more concurrent requests than database connections", () => {
  test(`mixed rush: ordering, paying and booking at the same time all finish`, async () => {
    const third = N / 3;
    const order = async (sessionId: number) => {
      const cart = await addCartLine(sessionId, { itemId: dish, clientKey: key() });
      return submitCart(sessionId, { expectedVersion: cart.version, idempotencyKey: key() });
    };
    const results = await Promise.all([
      ...sessionIds.slice(0, third).map(order),
      ...sessionIds.slice(third, 2 * third).map((id) => markBillPaid(branchId, id, { method: "card" })),
      ...Array.from({ length: third }, (_, i) =>
        createReservation({ branchId, startAt: DINNER, partySize: 2, guestName: "Rush", phone: `+65${phoneBase + i}`, locale: "en", idempotencyKey: key() }, { now: NOW }),
      ),
    ]);
    expect(results.filter((r) => !r.ok)).toEqual([]);
  }, 15_000);

  test(`${N} tables pay at once: every bill is paid exactly once`, async () => {
    const results = await Promise.all(sessionIds.map((id) => markBillPaid(branchId, id, { method: "cash" })));
    expect(results.filter((r) => !r.ok)).toEqual([]);
    const rows = await db.select({ status: bills.status }).from(bills).where(eq(bills.branchId, branchId));
    expect(rows).toHaveLength(N);
    expect(rows.every((r) => r.status === "paid")).toBe(true);
  }, 15_000);
});
