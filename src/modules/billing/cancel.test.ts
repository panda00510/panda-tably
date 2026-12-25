import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试造 / 清门店数据
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { menuCategories, menuItems } from "@/modules/hq-menu/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { orderBatches, orderLineCancellations, orderLines, tableSessions } from "@/modules/qr-ordering/schema"; // eslint-disable-line no-restricted-imports -- 测试直接查记录、清理数据
import { createArea, createTable } from "@/modules/branch-tables";
import { createCategory, createItem, setBranchItem } from "@/modules/hq-menu";
import {
  acknowledgeCancellations,
  addCartLine,
  closeSession,
  getCart,
  guestPoll,
  getFloor,
  listKitchenTickets,
  listOrders,
  listStaffOrders,
  listUnservedBatches,
  markBatchServed,
  markLineServed,
  openTable,
  submitCart,
  setServiceRequest,
  submitStaffOrder,
  undoBatchServed,
  type CancelInput,
} from "@/modules/qr-ordering";
import { bills, taxRules } from "./schema";
import { cancelDish, closeWithoutPayment, generateBill, getBill, hasUnpaidOrders, markBillPaid, seedDefaultTaxRules } from "./index";

// 退菜（D34）。测试库在各测试文件间共享：只建、只删自己的数据。
const suffix = Math.random().toString(36).slice(2, 8);
const branchIds: number[] = [];
let categoryId = 0;
let rice = 0; // $10.00
let tea = 0; // $2.00
let n = 0;
const key = () => `cx-${suffix}-${n++}`;

beforeAll(async () => {
  categoryId = (await createCategory({ name: { en: `Cancel test ${suffix}` } })).id;
  rice = (await createItem({ categoryId, name: { en: "Rice", zh: "饭" }, priceCents: 1000 })).id;
  tea = (await createItem({ categoryId, name: { en: "Tea", zh: "茶" }, priceCents: 200 })).id;
});

afterAll(async () => {
  if (branchIds.length) {
    await db.delete(bills).where(inArray(bills.branchId, branchIds));
    await db.delete(orderBatches).where(inArray(orderBatches.branchId, branchIds)); // 订单行和退菜记录级联删除
    await db.delete(tableSessions).where(inArray(tableSessions.branchId, branchIds));
    const tables = await db.select({ id: diningTables.id }).from(diningTables).where(inArray(diningTables.branchId, branchIds));
    if (tables.length) await db.delete(tableBlocks).where(inArray(tableBlocks.tableId, tables.map((t) => t.id)));
    await db.delete(diningTables).where(inArray(diningTables.branchId, branchIds));
    await db.delete(taxRules).where(inArray(taxRules.branchId, branchIds));
    await db.delete(branches).where(inArray(branches.id, branchIds));
  }
  await db.delete(menuItems).where(eq(menuItems.categoryId, categoryId));
  await db.delete(menuCategories).where(eq(menuCategories.id, categoryId));
  await pool.end();
});

/** 新门店 + 一张开着的桌，下一单：3 份饭 + 2 份茶。 */
async function setup() {
  const [b] = await db.insert(branches).values({ slug: `cx-${suffix}-${branchIds.length}`, name: { en: "Cancel test" } }).returning();
  const branchId = b!.id;
  branchIds.push(branchId);
  await seedDefaultTaxRules(branchId);
  const table = await createTable(branchId, { areaId: (await createArea(branchId, { name: { en: "Hall" } })).id, code: "T1", capacityMax: 4 });
  const session = await openTable(branchId, { tableId: table.id });
  await addCartLine(session.id, { itemId: rice, quantity: 3, clientKey: key() });
  const cart = await addCartLine(session.id, { itemId: tea, quantity: 2, clientKey: key() });
  const sent = await submitCart(session.id, { expectedVersion: cart.version, idempotencyKey: key() });
  if (!sent.ok) throw new Error("submit");
  const [batch] = await listOrders(session.id);
  return { branchId, table, session, sessionId: session.id, batchId: batch!.id, riceLine: batch!.lines[0]!.id, teaLine: batch!.lines[1]!.id };
}

const staff = { staffId: null, canCancelServed: false };
const manager = { staffId: null, canCancelServed: true };
const input = (lineId: number, quantity: number, expectedRemaining: number, more: Partial<CancelInput> = {}): CancelInput => ({
  lineId,
  quantity,
  expectedRemaining,
  reason: "changed_mind",
  requestKey: key(),
  ...more,
});
const records = (lineId: number) => db.select().from(orderLineCancellations).where(eq(orderLineCancellations.lineId, lineId));

/** 「知道了」确认到哪一条：测试里全认。 */
const ALL = 2_147_483_647;

describe("cancelDish", () => {
  test("partial: the order line stays as ordered, the record keeps who / why / whether served, the open bill is recalculated", async () => {
    const s = await setup();
    const before = await generateBill(s.branchId, s.sessionId);
    expect(before.subtotalCents).toBe(3400);
    expect(await cancelDish(s.branchId, s.sessionId, input(s.riceLine, 2, 3, { reason: "other", note: "  spilled \n on floor " }), staff)).toMatchObject({ ok: true, replayed: false });

    const [line] = await db.select().from(orderLines).where(eq(orderLines.id, s.riceLine));
    expect(line).toMatchObject({ quantity: 3, lineTotalCents: 3000 });
    expect(await records(s.riceLine)).toMatchObject([{ quantity: 2, reason: "other", note: "spilled on floor", served: false, branchId: s.branchId, cancelledBy: null }]);
    expect((await listOrders(s.sessionId))[0]).toMatchObject({ remainingSubtotalCents: 1400, lines: [{ remaining: 1, cancelled: 2 }, { remaining: 2, cancelled: 0 }] });
    // 已经生成的账单不用再打开就是新的
    expect(await getBill(s.branchId, s.sessionId)).toMatchObject({ status: "open", subtotalCents: 1400, totalCents: 1679, lines: [{ quantity: 1, lineTotalCents: 1000 }, { quantity: 2 }] });
  });

  test("a served dish needs a manager, checked against the database rather than what the screen showed", async () => {
    const s = await setup();
    await markLineServed(s.branchId, s.riceLine);
    expect(await cancelDish(s.branchId, s.sessionId, input(s.riceLine, 1, 3), staff)).toEqual({ ok: false, reason: "needs_manager" });
    expect(await records(s.riceLine)).toEqual([]);
    expect(await cancelDish(s.branchId, s.sessionId, input(s.riceLine, 1, 3), manager)).toMatchObject({ ok: true });
    expect(await records(s.riceLine)).toMatchObject([{ served: true }]);
    // 没出的那道普通员工照样能退
    expect(await cancelDish(s.branchId, s.sessionId, input(s.teaLine, 1, 2), staff)).toMatchObject({ ok: true });
  });

  test("another branch or another table's line is not found", async () => {
    const a = await setup();
    const b = await setup();
    expect(await cancelDish(b.branchId, a.sessionId, input(a.riceLine, 1, 3), manager)).toEqual({ ok: false, reason: "not_found" });
    expect(await cancelDish(b.branchId, b.sessionId, input(a.riceLine, 1, 3), manager)).toEqual({ ok: false, reason: "not_found" });
    expect(await records(a.riceLine)).toEqual([]);
    expect(await listStaffOrders(b.branchId, a.sessionId)).toEqual([]);
  });

  test("validation: reason from the list, a note for 'other', capped; never more than what is left", async () => {
    const s = await setup();
    for (const bad of [
      input(s.riceLine, 0, 3),
      input(s.riceLine, 1, 3, { reason: "nope" as never }),
      input(s.riceLine, 1, 3, { reason: "other" }),
      input(s.riceLine, 1, 3, { reason: "other", note: "   " }),
      input(s.riceLine, 1, 3, { note: "x".repeat(101) }),
    ])
      await expect(cancelDish(s.branchId, s.sessionId, bad, staff)).rejects.toThrow();
    expect(await cancelDish(s.branchId, s.sessionId, input(s.riceLine, 4, 3), staff)).toEqual({ ok: false, reason: "changed" });
    expect(await cancelDish(s.branchId, s.sessionId, input(s.riceLine, 1, 2), staff)).toEqual({ ok: false, reason: "changed" });
    expect(await records(s.riceLine)).toEqual([]);
  });

  test("retrying the same tap cancels once", async () => {
    const s = await setup();
    const once = input(s.riceLine, 1, 3);
    await cancelDish(s.branchId, s.sessionId, once, staff);
    expect(await cancelDish(s.branchId, s.sessionId, once, staff)).toMatchObject({ ok: true, replayed: true });
    expect(await records(s.riceLine)).toHaveLength(1);
  });

  test("the same request key with another quantity or reason is not a replay: 'changed'", async () => {
    const s = await setup();
    const first = input(s.riceLine, 1, 3);
    await cancelDish(s.branchId, s.sessionId, first, staff);
    for (const edited of [{ ...first, quantity: 2 }, { ...first, reason: "sold_out" as const }]) {
      expect(await cancelDish(s.branchId, s.sessionId, edited, staff)).toEqual({ ok: false, reason: "changed" });
    }
    expect(await records(s.riceLine)).toHaveLength(1);
  });

  test("two staff cancelling the same line from the same screen: exactly one wins", async () => {
    const s = await setup();
    const results = await Promise.all([1, 2, 3, 4].map(() => cancelDish(s.branchId, s.sessionId, input(s.riceLine, 1, 3), staff)));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok && r.reason === "changed")).toHaveLength(3);
    expect(await records(s.riceLine)).toHaveLength(1);
  });

  test("the database itself refuses cancelling more than ordered, even concurrently and bypassing the service", async () => {
    const s = await setup();
    const insert = (quantity: number) =>
      db.insert(orderLineCancellations).values({ branchId: s.branchId, lineId: s.riceLine, quantity, reason: "changed_mind", served: false, requestKey: key() });
    const both = await Promise.allSettled([insert(2), insert(2)]);
    expect(both.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(both.find((r) => r.status === "rejected")).toMatchObject({ reason: { cause: { constraint: "order_line_cancellations_within_ordered" } } });
    await expect(db.update(orderLineCancellations).set({ quantity: 4 }).where(eq(orderLineCancellations.lineId, s.riceLine))).rejects.toThrow();
    expect((await records(s.riceLine)).map((r) => r.quantity)).toEqual([2]);
  });

  test("paid or closed tables can't be changed; a retry of an already accepted cancel still says ok", async () => {
    const s = await setup();
    const done = input(s.teaLine, 1, 2);
    await cancelDish(s.branchId, s.sessionId, done, staff);
    const bill = await generateBill(s.branchId, s.sessionId);
    await markBillPaid(s.branchId, s.sessionId, { method: "cash" });
    expect(await cancelDish(s.branchId, s.sessionId, input(s.riceLine, 1, 3), manager)).toEqual({ ok: false, reason: "closed" });
    expect(await cancelDish(s.branchId, s.sessionId, done, staff)).toMatchObject({ ok: true, replayed: true });
    expect(await getBill(s.branchId, s.sessionId)).toMatchObject({ status: "paid", totalCents: bill.totalCents });

    const t = await setup();
    await closeSession(t.branchId, t.sessionId);
    expect(await cancelDish(t.branchId, t.sessionId, input(t.riceLine, 1, 3), manager)).toEqual({ ok: false, reason: "closed" });
  });

  test("cancel while someone pays: either the payment sees a new total, or the cancel is refused; money always matches the records", async () => {
    for (let i = 0; i < 4; i++) {
      const s = await setup();
      const { totalCents } = await generateBill(s.branchId, s.sessionId);
      const pay = () => markBillPaid(s.branchId, s.sessionId, { method: "card", expectedTotalCents: totalCents });
      const cancel = () => cancelDish(s.branchId, s.sessionId, input(s.riceLine, 1, 3), staff);
      const [a, b] = i % 2 ? await Promise.all([pay(), cancel()]) : (await Promise.all([cancel(), pay()])).reverse();
      const paid = a as Awaited<ReturnType<typeof pay>>;
      const cancelled = b as Awaited<ReturnType<typeof cancel>>;
      const bill = (await getBill(s.branchId, s.sessionId))!;
      if (cancelled.ok) {
        expect(paid).toMatchObject({ ok: false, reason: "stale" });
        expect(bill).toMatchObject({ status: "open", subtotalCents: 2400 });
      } else {
        expect(cancelled.reason).toBe("closed");
        expect(paid).toMatchObject({ ok: true });
        expect(bill).toMatchObject({ status: "paid", subtotalCents: 3400 });
      }
    }
  });

  test("cancel while the kitchen marks served: the record's served flag and the line always agree", async () => {
    for (let i = 0; i < 4; i++) {
      const s = await setup();
      const [r] = await Promise.all([cancelDish(s.branchId, s.sessionId, input(s.riceLine, 3, 3), staff), markLineServed(s.branchId, s.riceLine)]);
      const [line] = await db.select().from(orderLines).where(eq(orderLines.id, s.riceLine));
      if (r.ok) expect(line!.servedAt).toBeNull(); // 退光了就不能再出
      else {
        expect(r.reason).toBe("needs_manager");
        expect(line!.servedAt).not.toBeNull();
      }
    }
  });
});

describe("cancelled dishes everywhere else", () => {
  const ticketOf = async (branchId: number) => (await listKitchenTickets(branchId)).open[0];

  test("kitchen: the cancelled dish stays on the ticket until acknowledged, and can't be served", async () => {
    const s = await setup();
    await cancelDish(s.branchId, s.sessionId, input(s.riceLine, 3, 3, { reason: "sold_out" }), staff);
    expect((await ticketOf(s.branchId))!.lines[0]).toMatchObject({ quantity: 0, cancelled: 3, unseen: { quantity: 3, reason: "sold_out" } });
    expect(await markLineServed(s.branchId, s.riceLine)).toEqual({ ok: false, reason: "cancelled" });
    expect((await listUnservedBatches(s.branchId, s.sessionId))[0]!.lines).toEqual([{ quantity: 2, name: { en: "Tea", zh: "茶" } }]);

    // 「整单已出」只出还要做的；没点「知道了」之前票还在
    await markBatchServed(s.branchId, s.batchId);
    expect((await listKitchenTickets(s.branchId)).served).toEqual([]);
    expect((await ticketOf(s.branchId))!.id).toBe(s.batchId);
    const [line] = await db.select().from(orderLines).where(eq(orderLines.id, s.riceLine));
    expect(line!.servedAt).toBeNull();

    const other = await setup();
    expect(await acknowledgeCancellations(other.branchId, s.riceLine, ALL)).toEqual({ ok: false, reason: "not_found" });
    expect(await acknowledgeCancellations(s.branchId, s.riceLine, ALL)).toEqual({ ok: true, changed: true });
    const state = await listKitchenTickets(s.branchId);
    expect(state.open).toEqual([]);
    expect(state.served[0]!.lines.map((l) => [l.quantity, l.cancelled, l.unseen])).toEqual([[0, 3, null], [2, 0, null]]);
  });

  test("a ticket completed by a cancel: undo takes back the last dish that was actually served", async () => {
    const s = await setup();
    await markLineServed(s.branchId, s.teaLine, new Date(Date.now() - 60_000));
    await cancelDish(s.branchId, s.sessionId, input(s.riceLine, 3, 3), staff);
    await acknowledgeCancellations(s.branchId, s.riceLine, ALL);
    expect((await listKitchenTickets(s.branchId)).served).toHaveLength(1);
    await undoBatchServed(s.branchId, s.batchId);
    expect((await ticketOf(s.branchId))!.lines[1]!.servedAt).toBeNull();
  });

  test("the last dish served is then cancelled: undo still brings the other one back", async () => {
    const s = await setup();
    await markLineServed(s.branchId, s.riceLine, new Date(Date.now() - 2000)); // 误点
    await markLineServed(s.branchId, s.teaLine, new Date(Date.now() - 1000));
    await cancelDish(s.branchId, s.sessionId, input(s.teaLine, 2, 2), manager);
    expect(await undoBatchServed(s.branchId, s.batchId)).toEqual({ ok: true, changed: true });
    expect((await ticketOf(s.branchId))!.lines[0]!.servedAt).toBeNull();
  });

  test("everything cancelled: nothing owed, the batch is gone once seen, guests see 'cancelled', an empty $0 bill", async () => {
    const s = await setup();
    await generateBill(s.branchId, s.sessionId);
    await cancelDish(s.branchId, s.sessionId, input(s.riceLine, 3, 3), staff);
    await cancelDish(s.branchId, s.sessionId, input(s.teaLine, 2, 2), staff);
    expect(await hasUnpaidOrders(s.branchId, s.sessionId)).toBe(false);
    expect(await getBill(s.branchId, s.sessionId)).toMatchObject({ status: "open", lines: [], subtotalCents: 0, totalCents: 0 });
    expect(await listUnservedBatches(s.branchId, s.sessionId)).toEqual([]);
    await acknowledgeCancellations(s.branchId, s.riceLine, ALL);
    await acknowledgeCancellations(s.branchId, s.teaLine, ALL);
    expect(await listKitchenTickets(s.branchId)).toMatchObject({ open: [], served: [] });

    const polled = await guestPoll(s.table.qrToken, undefined);
    if (!polled.ok) throw new Error(polled.reason);
    expect(polled.state.orders[0]).toMatchObject({ status: "cancelled", subtotalCents: 0, lines: [{ quantity: 0, cancelled: 3, lineTotalCents: 0 }, { quantity: 0, cancelled: 2 }] });
    expect(JSON.stringify(polled.state.orders)).not.toContain("changed_mind"); // 原因不给客人
    expect((await getCart(s.sessionId)).lines).toEqual([]);
    expect((await listStaffOrders(s.branchId, s.sessionId))[0]!.lines[0]).toMatchObject({ ordered: 3, remaining: 0, cancellations: [{ quantity: 3, reason: "changed_mind" }] });
    // 计数器和原始记录没被动过
    const [{ total }] = (await db.execute<{ total: number }>(sql`select subtotal_cents as total from order_batches where id = ${s.batchId}`)).rows as [{ total: number }];
    expect(total).toBe(3400);
  });
});

describe("submitStaffOrder (D35)", () => {
  const items = () => [{ itemId: rice, options: {}, quantity: 2, note: "  no  salt " }];

  test("sends straight to the kitchen at the server's price, records the staff member, leaves the guests' cart alone", async () => {
    const s = await setup();
    const cart = await addCartLine(s.sessionId, { itemId: tea, clientKey: key() });
    const r = await submitStaffOrder(s.branchId, s.sessionId, { items: items(), idempotencyKey: key() }, null);
    expect(r).toEqual({ ok: true, seq: 2, replayed: false });
    expect((await listOrders(s.sessionId))[1]).toMatchObject({ remainingSubtotalCents: 2000, lines: [{ unitPriceCents: 1000, quantity: 2, note: "no salt" }] });
    expect(await getCart(s.sessionId)).toEqual(cart);
    expect((await listKitchenTickets(s.branchId)).open.map((t) => t.seq)).toEqual([1, 2]);
  });

  test("idempotent: retries and double taps make one batch", async () => {
    const s = await setup();
    const order = { items: items(), idempotencyKey: key() };
    const results = await Promise.all([1, 2, 3].map(() => submitStaffOrder(s.branchId, s.sessionId, order, null)));
    expect(results.filter((r) => r.ok && !r.replayed)).toHaveLength(1);
    expect(results.filter((r) => r.ok && r.replayed)).toHaveLength(2);
    expect(await listOrders(s.sessionId)).toHaveLength(2);
  });

  test("a sold-out dish rejects the whole order and says which line", async () => {
    const s = await setup();
    await setBranchItem(s.branchId, tea, { soldOut: true });
    const r = await submitStaffOrder(s.branchId, s.sessionId, { items: [...items(), { itemId: tea, options: {}, quantity: 1 }], idempotencyKey: key() }, null);
    expect(r).toEqual({ ok: false, reason: "unavailable", bad: [{ index: 1, why: "soldOut" }] });
    expect(await listOrders(s.sessionId)).toHaveLength(1);
  });

  test("other branch, closed table and bad input are refused", async () => {
    const a = await setup();
    const b = await setup();
    const order = () => ({ items: items(), idempotencyKey: key() });
    expect(await submitStaffOrder(b.branchId, a.sessionId, order(), null)).toEqual({ ok: false, reason: "not_found" });
    await expect(submitStaffOrder(a.branchId, a.sessionId, { items: [], idempotencyKey: key() }, null)).rejects.toThrow();
    await expect(submitStaffOrder(a.branchId, a.sessionId, { items: [{ itemId: rice, options: {}, quantity: 21 }], idempotencyKey: key() }, null)).rejects.toThrow();
    await closeSession(a.branchId, a.sessionId);
    expect(await submitStaffOrder(a.branchId, a.sessionId, order(), null)).toEqual({ ok: false, reason: "closed" });
    expect(await listOrders(a.sessionId)).toHaveLength(1);
  });
});

test("the floor card's 'bill asked, N not served' ignores cancelled dishes", async () => {
  const s = await setup();
  await setServiceRequest(s.sessionId, "bill", true);
  const unserved = async () => (await getFloor(s.branchId)).tables.find((t) => t.session?.id === s.sessionId)?.requests?.[0]?.unserved;
  expect(await unserved()).toBe(2);
  await cancelDish(s.branchId, s.sessionId, input(s.riceLine, 3, 3), staff);
  expect(await unserved()).toBe(1);
});

describe("kitchen acknowledgement", () => {
  test("only what was on screen is acknowledged: a cancellation made meanwhile keeps showing", async () => {
    const s = await setup();
    const unseen = async () => (await listKitchenTickets(s.branchId)).open[0]!.lines.find((l) => l.id === s.riceLine)!.unseen;
    await cancelDish(s.branchId, s.sessionId, input(s.riceLine, 1, 3), staff);
    const shown = (await unseen())!.id;
    await cancelDish(s.branchId, s.sessionId, input(s.riceLine, 1, 2), staff);
    await acknowledgeCancellations(s.branchId, s.riceLine, shown);
    expect((await unseen())?.quantity).toBe(1);
  });
});

describe("$0 bills (D36)", () => {
  async function allCancelled() {
    const s = await setup();
    await cancelDish(s.branchId, s.sessionId, input(s.riceLine, 3, 3), staff);
    await cancelDish(s.branchId, s.sessionId, input(s.teaLine, 2, 2), staff);
    return s;
  }

  test("no payment can be recorded; closing without payment needs no manager and leaves no paid bill", async () => {
    const s = await allCancelled();
    expect(await markBillPaid(s.branchId, s.sessionId, { method: "cash", expectedTotalCents: 0 })).toMatchObject({ ok: false, reason: "nothing_due" });
    expect(await closeWithoutPayment(s.branchId, s.sessionId)).toBe(true);
    expect(await getBill(s.branchId, s.sessionId)).toMatchObject({ status: "open", totalCents: 0, paymentMethod: null });
  });

  test("closing right after cancelling doesn't hide it from the kitchen: the notice stays until seen (or 30 minutes)", async () => {
    const s = await allCancelled();
    await closeWithoutPayment(s.branchId, s.sessionId);
    const [ticket] = (await listKitchenTickets(s.branchId)).open;
    expect(ticket!.lines.map((l) => [l.quantity, l.cancelled, l.unseen?.quantity])).toEqual([[0, 3, 3], [0, 2, 2]]);
    expect((await listKitchenTickets(s.branchId, new Date(Date.now() + 31 * 60_000))).open).toEqual([]);
    await acknowledgeCancellations(s.branchId, s.riceLine, ALL);
    await acknowledgeCancellations(s.branchId, s.teaLine, ALL);
    expect((await listKitchenTickets(s.branchId)).open).toEqual([]);
  });

  test("a partly cancelled dish on a closed table shows only the cancellation, nothing to serve", async () => {
    const s = await setup();
    await cancelDish(s.branchId, s.sessionId, input(s.riceLine, 1, 3), staff);
    await closeWithoutPayment(s.branchId, s.sessionId, { force: true });
    expect((await listKitchenTickets(s.branchId)).open[0]!.lines).toMatchObject([{ quantity: 0, cancelled: 1, unseen: { quantity: 1 } }]);
  });
});
