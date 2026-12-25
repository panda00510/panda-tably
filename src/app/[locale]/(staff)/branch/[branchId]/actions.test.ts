import { and, eq, inArray, like, or } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { db, pool } from "@/lib/db";
import { createArea, createTable, getActiveBlockByRef } from "@/modules/branch-tables";
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { bills } from "@/modules/billing/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { seedDefaultTaxRules } from "@/modules/billing";
import { createBranch, replaceWeeklyHours } from "@/modules/branches";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createCategory, createItem } from "@/modules/hq-menu";
import { menuCategories, menuItems } from "@/modules/hq-menu/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { notificationOutbox } from "@/modules/notifications/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { addCartLine, listKitchenTickets, listUnservedBatches, markBatchServed, markLineServed, openTable, submitCart } from "@/modules/qr-ordering";
import { orderBatches, tableSessions } from "@/modules/qr-ordering/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { completeReservationForSession, createReservation, DEFAULT_BOOKING_RULES, seatReservation, updateBookingRules } from "@/modules/reservation";
import { reservations } from "@/modules/reservation/schema"; // eslint-disable-line no-restricted-imports -- 测试直接查预订状态、清理数据

// 看板的结账 / 关台 server action：登录态用假的，其余全走真实 service 和数据库。
const staffNow = vi.hoisted(() => ({ role: "branch_staff" as "branch_staff" | "branch_manager", branchId: 0 }));
vi.mock("@/modules/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/auth")>()),
  requireBranchAccess: vi.fn(async () => ({ id: undefined, name: "T", role: staffNow.role, branchId: staffNow.branchId })),
}));
// 默认走真实实现；个别用例让「预订标为已完成」这一步失败一次。
vi.mock("@/modules/reservation", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/modules/reservation")>();
  return { ...real, completeReservationForSession: vi.fn(real.completeReservationForSession) };
});
const { clearSessionAction, closeSessionAction, openTableAction, payBillAction, loadBillAction } = await import("./actions");
const failCompletionOnce = () => {
  vi.mocked(completeReservationForSession).mockRejectedValueOnce(new Error("db down"));
  return vi.spyOn(console, "error").mockImplementation(() => {});
};

const suffix = Math.random().toString(36).slice(2, 8);
const branchIds: number[] = [];
let categoryId = 0;
let tea = 0;
let n = 0;
const key = () => `act-${suffix}-${n++}`;

beforeAll(async () => {
  categoryId = (await createCategory({ name: { en: `Action test ${suffix}` } })).id;
  tea = (await createItem({ categoryId, name: { en: "Tea" }, priceCents: 200 })).id;
});
afterAll(async () => {
  if (branchIds.length) {
    const resv = await db.select({ id: reservations.id }).from(reservations).where(inArray(reservations.branchId, branchIds));
    if (resv.length) await db.delete(notificationOutbox).where(or(...resv.map((r) => like(notificationOutbox.dedupeKey, `reservation:${r.id}:%`))));
    await db.delete(reservations).where(inArray(reservations.branchId, branchIds));
    const sessions = await db.select({ id: tableSessions.id }).from(tableSessions).where(inArray(tableSessions.branchId, branchIds));
    await db.delete(bills).where(inArray(bills.branchId, branchIds));
    if (sessions.length) await db.delete(orderBatches).where(inArray(orderBatches.sessionId, sessions.map((s) => s.id)));
    await db.delete(tableSessions).where(inArray(tableSessions.branchId, branchIds));
    const tables = await db.select({ id: diningTables.id }).from(diningTables).where(inArray(diningTables.branchId, branchIds));
    if (tables.length) await db.delete(tableBlocks).where(inArray(tableBlocks.tableId, tables.map((t) => t.id)));
    await db.delete(diningTables).where(inArray(diningTables.branchId, branchIds));
    await db.delete(branches).where(inArray(branches.id, branchIds)); // tax_rules 随门店级联删除
  }
  await db.delete(menuItems).where(eq(menuItems.categoryId, categoryId));
  await db.delete(menuCategories).where(eq(menuCategories.id, categoryId));
  await pool.end();
});
beforeEach(() => {
  staffNow.role = "branch_staff";
});

const NOW = new Date("2026-12-14T12:00:00+08:00");
const START = new Date("2026-12-18T19:00:00+08:00"); // 周五
// 每次订座换一个号码：同一手机号订太多次会被限流。
const phone = () => `+65${86_000_000 + Math.floor(Math.random() * 900_000)}`;

/** 新门店 + 一张桌；seatBooking 为真时先订座再入座（散客则直接开台）。 */
async function setup(seatBooking: boolean, withRules = true) {
  const branch = await createBranch({ slug: `act-${suffix}-${branchIds.length}`, name: { en: "Action test" } });
  branchIds.push(branch.id);
  staffNow.branchId = branch.id;
  if (withRules) await seedDefaultTaxRules(branch.id);
  await replaceWeeklyHours(branch.id, [{ weekday: 5, opensAt: "18:00", closesAt: "22:00" }]);
  await updateBookingRules(branch.id, { ...DEFAULT_BOOKING_RULES, turnoverMinutes: 0, durationMinutes: 60, minLeadMinutes: 0 });
  const table = await createTable(branch.id, { areaId: (await createArea(branch.id, { name: { en: "Hall" } })).id, code: "T1", capacityMax: 4 });
  let reservationId: number | null = null;
  let sessionId: number;
  if (seatBooking) {
    const r = await createReservation({ branchId: branch.id, startAt: START, partySize: 2, guestName: "Alex", phone: phone(), locale: "en", idempotencyKey: key() }, { now: NOW });
    if (!r.ok) throw new Error(r.reason);
    reservationId = r.reservation.id;
    const seated = await seatReservation(branch.id, reservationId, { now: START });
    if (!seated.ok) throw new Error(seated.reason);
    sessionId = seated.reservation.sessionId!;
  } else sessionId = (await openTable(branch.id, { tableId: table.id })).id;
  return { branchId: branch.id, sessionId, reservationId };
}
/** 下一单；默认让厨房出掉（大部分用例关心的是账单和关台，不是 D16 的「还有没出的单」提示）。 */
async function order(sessionId: number, opts: { served?: boolean } = {}) {
  const cart = await addCartLine(sessionId, { itemId: tea, quantity: 2, clientKey: key() });
  const r = await submitCart(sessionId, { expectedVersion: cart.version, idempotencyKey: key() });
  if (!r.ok) throw new Error("submit");
  if (opts.served ?? true) {
    const batches = await db.select({ id: orderBatches.id }).from(orderBatches).where(eq(orderBatches.sessionId, sessionId));
    for (const b of batches) await markBatchServed(staffNow.branchId, b.id);
  }
}
const sessionStatus = async (id: number) => (await db.select().from(tableSessions).where(eq(tableSessions.id, id)))[0]!.status;
const reservationStatus = async (id: number) => (await db.select().from(reservations).where(eq(reservations.id, id)))[0]!.status;

describe("payBillAction", () => {
  test("pays the bill, closes the session and completes the seated reservation in one flow", async () => {
    const { branchId, sessionId, reservationId } = await setup(true);
    await order(sessionId);
    const bill = await loadBillAction(branchId, sessionId);
    expect(bill).toMatchObject({ ok: true, bill: { status: "open", subtotalCents: 400, totalCents: 480 } }); // 4.00 + 0.40 SC + 0.40 GST（4.40 × 9% = 0.396）
    const r = await payBillAction(branchId, sessionId, "card", 480);
    expect(r).toMatchObject({ ok: true, alreadyPaid: false, bill: { status: "paid", paymentMethod: "card", totalCents: 480 } });
    expect(r.floor.tables[0]?.state).toBe("cleaning");
    expect(await sessionStatus(sessionId)).toBe("closed");
    expect(await reservationStatus(reservationId!)).toBe("completed");
  });

  test("pressing it again retries the reservation step: a paid bill whose reservation is still 'seated' gets completed", async () => {
    const { branchId, sessionId, reservationId } = await setup(true);
    await order(sessionId);
    await payBillAction(branchId, sessionId, "cash", 480);
    await db.update(reservations).set({ status: "seated" }).where(eq(reservations.id, reservationId!)); // 模拟第一次付款后「标完成」那步失败
    const again = await payBillAction(branchId, sessionId, "cash", 480);
    expect(again.ok).toBe(true);
    expect(await reservationStatus(reservationId!)).toBe("completed");
  });

  test("a second cashier with another method is told it was already paid, and by which method", async () => {
    const { branchId, sessionId } = await setup(false);
    await order(sessionId);
    await payBillAction(branchId, sessionId, "cash", 480);
    expect(await payBillAction(branchId, sessionId, "card", 480)).toMatchObject({ ok: true, alreadyPaid: true, bill: { paymentMethod: "cash" } });
  });

  test("stale total: nothing is paid, the session and the reservation stay as they were", async () => {
    const { branchId, sessionId, reservationId } = await setup(true);
    await order(sessionId);
    await order(sessionId);
    const r = await payBillAction(branchId, sessionId, "cash", 480);
    expect(r).toMatchObject({ ok: false, error: "stale", bill: { totalCents: 959 } });
    expect(await sessionStatus(sessionId)).toBe("open");
    expect(await reservationStatus(reservationId!)).toBe("seated");
  });

  test("missing tax rules: reported as an error, the table stays open", async () => {
    const { branchId, sessionId } = await setup(false, false);
    await order(sessionId);
    expect(await loadBillAction(branchId, sessionId)).toEqual({ ok: false, error: "missingRules" });
    expect(await payBillAction(branchId, sessionId, "cash", 0)).toMatchObject({ ok: false, error: "missingRules" });
    expect(await sessionStatus(sessionId)).toBe("open");
  });

  test("another branch's session id looks like it doesn't exist; a bogus method is invalid", async () => {
    const a = await setup(false);
    await order(a.sessionId);
    const b = await setup(false); // 登录态现在是 b 店
    expect(await loadBillAction(b.branchId, a.sessionId)).toEqual({ ok: false, error: "notFound" });
    expect(await payBillAction(b.branchId, a.sessionId, "cash", 0)).toMatchObject({ ok: false, error: "notFound" });
    expect(await payBillAction(b.branchId, b.sessionId, "bitcoin" as never, 0)).toMatchObject({ ok: false, error: "invalid" });
    expect(await sessionStatus(a.sessionId)).toBe("open");
    expect(await sessionStatus(b.sessionId)).toBe("open");
  });
});

describe("closeSessionAction (close without paying)", () => {
  test("a table with orders but no payment is refused for staff, even with force", async () => {
    const { branchId, sessionId } = await setup(false);
    await order(sessionId);
    expect(await closeSessionAction(branchId, sessionId)).toMatchObject({ ok: false, error: "unpaid" });
    expect(await closeSessionAction(branchId, sessionId, true)).toMatchObject({ ok: false, error: "unpaid" });
    expect(await sessionStatus(sessionId)).toBe("open");
  });

  test("a manager can force it; the seated reservation is completed on the same path", async () => {
    const { branchId, sessionId, reservationId } = await setup(true);
    await order(sessionId);
    staffNow.role = "branch_manager";
    expect(await closeSessionAction(branchId, sessionId)).toMatchObject({ ok: false, error: "unpaid" }); // 不带 force 仍拦
    expect(await closeSessionAction(branchId, sessionId, true)).toMatchObject({ ok: true });
    expect(await sessionStatus(sessionId)).toBe("closed");
    expect(await reservationStatus(reservationId!)).toBe("completed");
  });

  test("an empty table (nothing ordered) closes without ceremony; a paid table closes fine too", async () => {
    const a = await setup(true);
    expect(await closeSessionAction(a.branchId, a.sessionId)).toMatchObject({ ok: true });
    expect(await sessionStatus(a.sessionId)).toBe("closed");
    expect(await reservationStatus(a.reservationId!)).toBe("completed");

    const b = await setup(false);
    await order(b.sessionId);
    await payBillAction(b.branchId, b.sessionId, "cash", 480);
    expect(await closeSessionAction(b.branchId, b.sessionId)).toMatchObject({ ok: true }); // 已关台，重复关台原样成功
  });
});

describe("D16: closing a table with unserved kitchen orders asks first", () => {
  test("plain close: the unserved orders come back as a list, nothing is closed; confirming closes it", async () => {
    const { branchId, sessionId, reservationId } = await setup(true);
    await order(sessionId, { served: false });
    await order(sessionId, { served: false });
    const unserved = await listUnservedBatches(branchId, sessionId);
    expect(unserved).toHaveLength(2);
    expect(unserved[0]).toMatchObject({ seq: 1, lines: [{ quantity: 2, name: { en: "Tea" } }] });
    expect(unserved[0]!.seq).toBeLessThan(unserved[1]!.seq);
    staffNow.role = "branch_manager";
    const r = await closeSessionAction(branchId, sessionId, true); // 经理强制关台（免单）也要先确认出餐情况
    expect(r).toMatchObject({ ok: false, error: "unserved", unserved: [{ seq: 1 }, { seq: 2 }] });
    expect(await sessionStatus(sessionId)).toBe("open");
    expect(await reservationStatus(reservationId!)).toBe("seated");
    expect(await closeSessionAction(branchId, sessionId, true, true)).toMatchObject({ ok: true });
    expect(await sessionStatus(sessionId)).toBe("closed");
    expect(await reservationStatus(reservationId!)).toBe("completed");
  });

  test("close and checkout warn only about the dishes not served yet (D32)", async () => {
    const { branchId, sessionId } = await setup(false);
    await addCartLine(sessionId, { itemId: tea, clientKey: key() });
    const cart = await addCartLine(sessionId, { itemId: tea, quantity: 3, clientKey: key() });
    await submitCart(sessionId, { expectedVersion: cart.version, idempotencyKey: key() });
    const [ticket] = (await listKitchenTickets(branchId)).open;
    await markLineServed(branchId, ticket!.lines[0]!.id);
    const first = await payBillAction(branchId, sessionId, "card", 800);
    expect(first).toMatchObject({ ok: false, error: "unserved" });
    if (first.ok || first.error !== "unserved") throw new Error("expected unserved");
    expect(first.unserved.map((b) => b.lines.map((l) => l.quantity))).toEqual([[3]]);
    await markLineServed(branchId, ticket!.lines[1]!.id);
    expect(await listUnservedBatches(branchId, sessionId)).toEqual([]);
  });

  test("an unpaid table is still refused as unpaid first (the unserved prompt only comes once payment isn't the problem)", async () => {
    const { branchId, sessionId } = await setup(false);
    await order(sessionId, { served: false });
    expect(await closeSessionAction(branchId, sessionId, false, true)).toMatchObject({ ok: false, error: "unpaid" });
    expect(await closeSessionAction(branchId, sessionId)).toMatchObject({ ok: false, error: "unpaid" });
  });

  test("an empty table or one where everything was served closes without a prompt", async () => {
    const a = await setup(false);
    expect(await closeSessionAction(a.branchId, a.sessionId)).toMatchObject({ ok: true });
    const b = await setup(false);
    await order(b.sessionId, { served: true });
    staffNow.role = "branch_manager";
    expect(await closeSessionAction(b.branchId, b.sessionId, true)).toMatchObject({ ok: true });
  });

  test("checkout: payBillAction returns the list first, pays nothing; confirming pays and closes", async () => {
    const { branchId, sessionId, reservationId } = await setup(true);
    await order(sessionId, { served: false });
    const first = await payBillAction(branchId, sessionId, "card", 480);
    expect(first).toMatchObject({ ok: false, error: "unserved", unserved: [{ seq: 1, lines: [{ quantity: 2 }] }] });
    expect(await sessionStatus(sessionId)).toBe("open");
    expect(await reservationStatus(reservationId!)).toBe("seated");
    const bill = await loadBillAction(branchId, sessionId);
    expect(bill).toMatchObject({ ok: true, bill: { status: "open" } }); // 没有被冻结
    const paid = await payBillAction(branchId, sessionId, "card", 480, true);
    expect(paid).toMatchObject({ ok: true, bill: { status: "paid" } });
    expect(await sessionStatus(sessionId)).toBe("closed");
    expect(await reservationStatus(reservationId!)).toBe("completed");
  });

  test("another branch's session id lists nothing (no information leaks across branches)", async () => {
    const a = await setup(false);
    await order(a.sessionId, { served: false });
    const b = await setup(false);
    expect(await listUnservedBatches(b.branchId, a.sessionId)).toEqual([]);
  });
});

describe("the reservation step failing after the table is already closed", () => {
  test("payment still reports ok; clearing the table completes the booking left in 'seated'", async () => {
    const { branchId, sessionId, reservationId } = await setup(true);
    await order(sessionId);
    const log = failCompletionOnce();
    expect(await payBillAction(branchId, sessionId, "cash", 480)).toMatchObject({ ok: true, bill: { status: "paid" } });
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
    expect(await reservationStatus(reservationId!)).toBe("seated");
    expect(await clearSessionAction(branchId, sessionId)).toMatchObject({ ok: true });
    expect(await reservationStatus(reservationId!)).toBe("completed");
  });

  test("closing without payment and clearing still report ok", async () => {
    const { branchId, sessionId, reservationId } = await setup(true);
    let log = failCompletionOnce();
    expect(await closeSessionAction(branchId, sessionId)).toMatchObject({ ok: true });
    log.mockRestore();
    log = failCompletionOnce();
    expect(await clearSessionAction(branchId, sessionId)).toMatchObject({ ok: true });
    log.mockRestore();
    expect(await reservationStatus(reservationId!)).toBe("seated");
  });
});

describe("openTableAction", () => {
  test("a blockId sent by the browser is ignored: a booking's hold is only taken over by seating it", async () => {
    const { branchId, sessionId } = await setup(false);
    await closeSessionAction(branchId, sessionId);
    await clearSessionAction(branchId, sessionId);
    const r = await createReservation({ branchId, startAt: START, partySize: 2, guestName: "Alex", phone: phone(), locale: "en", idempotencyKey: key() }, { now: NOW });
    if (!r.ok) throw new Error(r.reason);
    const hold = (await getActiveBlockByRef(branchId, "reservation", r.reservation.id))!;
    const input = { partySize: 2, durationMinutes: 60, blockId: hold.id };
    expect((await openTableAction(branchId, hold.tableId, input)).ok).toBe(true);
    const [open] = await db.select().from(tableSessions).where(and(eq(tableSessions.tableId, hold.tableId), eq(tableSessions.status, "open")));
    expect(open!.blockId).not.toBe(hold.id);
    await closeSessionAction(branchId, open!.id);
    expect((await getActiveBlockByRef(branchId, "reservation", r.reservation.id))?.id).toBe(hold.id);
  });
});
