import { and, eq, inArray, like, or } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import { db, pool } from "@/lib/db";
import { createArea, createTable, getActiveBlockByRef, type FloorActionResult } from "@/modules/branch-tables";
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { bills, unpaidClosures } from "@/modules/billing/schema"; // eslint-disable-line no-restricted-imports -- 测试直接查账单和核销、清理数据
import { listUnpaidClosures, seedDefaultTaxRules, type BillLoadResult, type BillPayResult } from "@/modules/billing";
import { createBranch, replaceWeeklyHours } from "@/modules/branches";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createCategory, createItem } from "@/modules/hq-menu";
import { menuCategories, menuItems } from "@/modules/hq-menu/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { notificationOutbox } from "@/modules/notifications/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { addCartLine, listKitchenTickets, listUnservedBatches, markBatchServed, markLineServed, openTable, setServiceRequest, submitCart, submitStaffOrder } from "@/modules/qr-ordering";
import { orderBatches, serviceRequests, tableSessions } from "@/modules/qr-ordering/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { completeReservationForSession, createReservation, DEFAULT_BOOKING_RULES, seatReservation, updateBookingRules } from "@/modules/reservation";
import { reservations } from "@/modules/reservation/schema"; // eslint-disable-line no-restricted-imports -- 测试直接查预订状态、清理数据

// 桌态看板和结账面板的接口（M13）：登录态用假的（权限矩阵另测），其余全走真实 service 和数据库。
const staffNow = vi.hoisted(() => ({ role: "branch_staff" as "branch_staff" | "branch_manager", branchId: 0 }));
vi.mock("@/modules/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/auth")>()),
  getCurrentStaff: vi.fn(async () => ({ id: undefined, name: "T", role: staffNow.role, branchId: staffNow.branchId })),
}));
// 默认走真实实现；个别用例让「预订标为已完成」这一步失败一次。
vi.mock("@/modules/reservation", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/modules/reservation")>();
  return { ...real, completeReservationForSession: vi.fn(real.completeReservationForSession) };
});
const { POST } = await import("./route");

/** 和浏览器发的一样：POST JSON，业务结果 200。 */
async function send<T = FloorActionResult>(op: string, branchId: number, body: object): Promise<T> {
  const request = new Request("http://t/floor", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const response = await POST(request, { params: Promise.resolve({ branchId: String(branchId), op }) });
  expect(response.status).toBe(200);
  return (await response.json()) as T;
}
const loadBill = (branchId: number, sessionId: number) => send<BillLoadResult>("bill", branchId, { sessionId });
const pay = (branchId: number, sessionId: number, method: string, expectedTotalCents: number, confirmUnserved?: boolean) =>
  send<BillPayResult>("pay", branchId, { sessionId, method, expectedTotalCents, confirmUnserved });
const close = (branchId: number, sessionId: number, force?: boolean, confirmUnserved?: boolean) => send("close", branchId, { sessionId, force, confirmUnserved });
const clear = (branchId: number, sessionId: number) => send("clear", branchId, { sessionId });
const open = (branchId: number, tableId: number, extra: object = {}) => send("open", branchId, { tableId, partySize: 2, durationMinutes: 60, requestKey: key(), ...extra });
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
    await db.delete(serviceRequests).where(inArray(serviceRequests.branchId, branchIds));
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

describe("pay", () => {
  test("pays the bill, closes the session and completes the seated reservation in one flow", async () => {
    const { branchId, sessionId, reservationId } = await setup(true);
    await order(sessionId);
    const bill = await loadBill(branchId, sessionId);
    expect(bill).toMatchObject({ ok: true, bill: { status: "open", subtotalCents: 400, totalCents: 480 } }); // 4.00 + 0.40 SC + 0.40 GST（4.40 × 9% = 0.396）
    const r = await pay(branchId, sessionId, "card", 480);
    expect(r).toMatchObject({ ok: true, alreadyPaid: false, bill: { status: "paid", paymentMethod: "card", totalCents: 480 } });
    expect(r.floor.tables[0]?.state).toBe("cleaning");
    expect(await sessionStatus(sessionId)).toBe("closed");
    expect(await reservationStatus(reservationId!)).toBe("completed");
  });

  test("pressing it again retries the reservation step: a paid bill whose reservation is still 'seated' gets completed", async () => {
    const { branchId, sessionId, reservationId } = await setup(true);
    await order(sessionId);
    await pay(branchId, sessionId, "cash", 480);
    await db.update(reservations).set({ status: "seated" }).where(eq(reservations.id, reservationId!)); // 模拟第一次付款后「标完成」那步失败
    const again = await pay(branchId, sessionId, "cash", 480);
    expect(again.ok).toBe(true);
    expect(await reservationStatus(reservationId!)).toBe("completed");
  });

  test("a second cashier with another method is told it was already paid, and by which method", async () => {
    const { branchId, sessionId } = await setup(false);
    await order(sessionId);
    await pay(branchId, sessionId, "cash", 480);
    expect(await pay(branchId, sessionId, "card", 480)).toMatchObject({ ok: true, alreadyPaid: true, bill: { paymentMethod: "cash" } });
  });

  test("stale total: nothing is paid, the session and the reservation stay as they were", async () => {
    const { branchId, sessionId, reservationId } = await setup(true);
    await order(sessionId);
    await order(sessionId);
    const r = await pay(branchId, sessionId, "cash", 480);
    expect(r).toMatchObject({ ok: false, error: "stale", bill: { totalCents: 959 } });
    expect(await sessionStatus(sessionId)).toBe("open");
    expect(await reservationStatus(reservationId!)).toBe("seated");
  });

  test("missing tax rules: reported as an error, the table stays open", async () => {
    const { branchId, sessionId } = await setup(false, false);
    await order(sessionId);
    expect(await loadBill(branchId, sessionId)).toEqual({ ok: false, error: "missingRules" });
    expect(await pay(branchId, sessionId, "cash", 0)).toMatchObject({ ok: false, error: "missingRules" });
    expect(await sessionStatus(sessionId)).toBe("open");
  });

  test("another branch's session id looks like it doesn't exist; a bogus method is invalid", async () => {
    const a = await setup(false);
    await order(a.sessionId);
    const b = await setup(false); // 登录态现在是 b 店
    expect(await loadBill(b.branchId, a.sessionId)).toEqual({ ok: false, error: "notFound" });
    expect(await pay(b.branchId, a.sessionId, "cash", 0)).toMatchObject({ ok: false, error: "notFound" });
    expect(await pay(b.branchId, b.sessionId, "bitcoin" as never, 0)).toMatchObject({ ok: false, error: "invalid" });
    expect(await sessionStatus(a.sessionId)).toBe("open");
    expect(await sessionStatus(b.sessionId)).toBe("open");
  });
});

describe("close (without paying)", () => {
  test("a table with orders but no payment is refused for staff, even with force", async () => {
    const { branchId, sessionId } = await setup(false);
    await order(sessionId);
    expect(await close(branchId, sessionId)).toMatchObject({ ok: false, error: "unpaid" });
    expect(await close(branchId, sessionId, true)).toMatchObject({ ok: false, error: "unpaid" });
    expect(await sessionStatus(sessionId)).toBe("open");
  });

  test("a manager can force it; the seated reservation is completed on the same path", async () => {
    const { branchId, sessionId, reservationId } = await setup(true);
    await order(sessionId);
    staffNow.role = "branch_manager";
    expect(await close(branchId, sessionId)).toMatchObject({ ok: false, error: "unpaid" }); // 不带 force 仍拦
    expect(await close(branchId, sessionId, true)).toMatchObject({ ok: true });
    expect(await sessionStatus(sessionId)).toBe("closed");
    expect(await reservationStatus(reservationId!)).toBe("completed");
  });

  test("an empty table (nothing ordered) closes without ceremony; a paid table closes fine too", async () => {
    const a = await setup(true);
    expect(await close(a.branchId, a.sessionId)).toMatchObject({ ok: true });
    expect(await sessionStatus(a.sessionId)).toBe("closed");
    expect(await reservationStatus(a.reservationId!)).toBe("completed");

    const b = await setup(false);
    await order(b.sessionId);
    await pay(b.branchId, b.sessionId, "cash", 480);
    expect(await close(b.branchId, b.sessionId)).toMatchObject({ ok: true }); // 已关台，重复关台原样成功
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
    const r = await close(branchId, sessionId, true); // 经理强制关台（免单）也要先确认出餐情况
    expect(r).toMatchObject({ ok: false, error: "unserved", unserved: [{ seq: 1 }, { seq: 2 }] });
    expect(await sessionStatus(sessionId)).toBe("open");
    expect(await reservationStatus(reservationId!)).toBe("seated");
    expect(await close(branchId, sessionId, true, true)).toMatchObject({ ok: true });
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
    const first = await pay(branchId, sessionId, "card", 800);
    expect(first).toMatchObject({ ok: false, error: "unserved" });
    if (first.ok || first.error !== "unserved") throw new Error("expected unserved");
    expect(first.unserved.map((b) => b.lines.map((l) => l.quantity))).toEqual([[3]]);
    await markLineServed(branchId, ticket!.lines[1]!.id);
    expect(await listUnservedBatches(branchId, sessionId)).toEqual([]);
  });

  test("an unpaid table is still refused as unpaid first (the unserved prompt only comes once payment isn't the problem)", async () => {
    const { branchId, sessionId } = await setup(false);
    await order(sessionId, { served: false });
    expect(await close(branchId, sessionId, false, true)).toMatchObject({ ok: false, error: "unpaid" });
    expect(await close(branchId, sessionId)).toMatchObject({ ok: false, error: "unpaid" });
  });

  test("an empty table or one where everything was served closes without a prompt", async () => {
    const a = await setup(false);
    expect(await close(a.branchId, a.sessionId)).toMatchObject({ ok: true });
    const b = await setup(false);
    await order(b.sessionId, { served: true });
    staffNow.role = "branch_manager";
    expect(await close(b.branchId, b.sessionId, true)).toMatchObject({ ok: true });
  });

  test("checkout: pay returns the list first, pays nothing; confirming pays and closes", async () => {
    const { branchId, sessionId, reservationId } = await setup(true);
    await order(sessionId, { served: false });
    const first = await pay(branchId, sessionId, "card", 480);
    expect(first).toMatchObject({ ok: false, error: "unserved", unserved: [{ seq: 1, lines: [{ quantity: 2 }] }] });
    expect(await sessionStatus(sessionId)).toBe("open");
    expect(await reservationStatus(reservationId!)).toBe("seated");
    const bill = await loadBill(branchId, sessionId);
    expect(bill).toMatchObject({ ok: true, bill: { status: "open" } }); // 没有被冻结
    const paid = await pay(branchId, sessionId, "card", 480, true);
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
    expect(await pay(branchId, sessionId, "cash", 480)).toMatchObject({ ok: true, bill: { status: "paid" } });
    expect(log).toHaveBeenCalledOnce();
    log.mockRestore();
    expect(await reservationStatus(reservationId!)).toBe("seated");
    expect(await clear(branchId, sessionId)).toMatchObject({ ok: true });
    expect(await reservationStatus(reservationId!)).toBe("completed");
  });

  test("closing without payment and clearing still report ok", async () => {
    const { branchId, sessionId, reservationId } = await setup(true);
    let log = failCompletionOnce();
    expect(await close(branchId, sessionId)).toMatchObject({ ok: true });
    log.mockRestore();
    log = failCompletionOnce();
    expect(await clear(branchId, sessionId)).toMatchObject({ ok: true });
    log.mockRestore();
    expect(await reservationStatus(reservationId!)).toBe("seated");
  });
});

describe("open", () => {
  test("a blockId sent by the browser is ignored: a booking's hold is only taken over by seating it", async () => {
    const { branchId, sessionId } = await setup(false);
    await close(branchId, sessionId);
    await clear(branchId, sessionId);
    const r = await createReservation({ branchId, startAt: START, partySize: 2, guestName: "Alex", phone: phone(), locale: "en", idempotencyKey: key() }, { now: NOW });
    if (!r.ok) throw new Error(r.reason);
    const hold = (await getActiveBlockByRef(branchId, "reservation", r.reservation.id))!;
    expect((await open(branchId, hold.tableId, { blockId: hold.id })).ok).toBe(true);
    const [live] = await db.select().from(tableSessions).where(and(eq(tableSessions.tableId, hold.tableId), eq(tableSessions.status, "open")));
    expect(live!.blockId).not.toBe(hold.id);
    await close(branchId, live!.id);
    expect((await getActiveBlockByRef(branchId, "reservation", r.reservation.id))?.id).toBe(hold.id);
  });
});

// ---------- M13：回应丢了原样重发、两名员工同时操作同一桌 ----------

/** setup 之外再加一张桌。 */
const secondTable = async (branchId: number, code = "T2") =>
  (await createTable(branchId, { areaId: (await createArea(branchId, { name: { en: `Area ${code}` } })).id, code, capacityMax: 4 })).id;
const sessionRow = async (id: number) => (await db.select().from(tableSessions).where(eq(tableSessions.id, id)))[0]!;
const sessionsOf = (branchId: number) => db.select().from(tableSessions).where(eq(tableSessions.branchId, branchId));
const billsOf = (sessionId: number) => db.select().from(bills).where(eq(bills.sessionId, sessionId));
const closuresOf = (sessionId: number) => db.select().from(unpaidClosures).where(eq(unpaidClosures.sessionId, sessionId));
const blocksOf = async (tableId: number) => db.select().from(tableBlocks).where(eq(tableBlocks.tableId, tableId));
const endOf = async (sessionId: number) => {
  const [block] = await db.select().from(tableBlocks).where(eq(tableBlocks.id, (await sessionRow(sessionId)).blockId!));
  return block!.during.end.getTime();
};

describe("resending the same request", () => {
  test("open: the same key opens once; after that party left, the old key only says the table changed", async () => {
    const { branchId } = await setup(false);
    const t2 = await secondTable(branchId);
    const requestKey = key();
    expect(await open(branchId, t2, { requestKey })).toMatchObject({ ok: true });
    expect(await open(branchId, t2, { requestKey })).toMatchObject({ ok: true });
    const [opened, ...rest] = (await sessionsOf(branchId)).filter((s) => s.tableId === t2);
    expect(rest).toEqual([]);
    expect(await blocksOf(t2)).toHaveLength(1);
    expect(await open(branchId, t2)).toMatchObject({ ok: false, error: "inUse" }); // 别的编号 = 另一次开台

    await close(branchId, opened!.id);
    expect(await open(branchId, t2, { requestKey })).toMatchObject({ ok: false, error: "badState" }); // 待清台
    await clear(branchId, opened!.id);
    expect(await open(branchId, t2, { requestKey })).toMatchObject({ ok: false, error: "badState" }); // 已清台：不能开出第二拨
    expect((await sessionsOf(branchId)).filter((s) => s.tableId === t2)).toHaveLength(1);
  });

  test("open: two copies of one request arriving together both succeed, one session; a missing key is refused", async () => {
    const { branchId } = await setup(false);
    for (const code of ["T2", "T3", "T4"]) {
      const table = await secondTable(branchId, code);
      const requestKey = key();
      const both = await Promise.all([open(branchId, table, { requestKey }), open(branchId, table, { requestKey })]);
      expect(both.map((r) => r.ok)).toEqual([true, true]);
      expect((await sessionsOf(branchId)).filter((s) => s.tableId === table)).toHaveLength(1);
    }
    const t5 = await secondTable(branchId, "T5");
    expect(await open(branchId, t5, { requestKey: undefined })).toMatchObject({ ok: false, error: "invalid" });
    expect(await blocksOf(t5)).toEqual([]);
  });

  test("seat: sending it again is still a success with one session", async () => {
    const { branchId, sessionId, reservationId } = await setup(true); // setup 已经入座过一次
    expect(await send("seat", branchId, { reservationId })).toMatchObject({ ok: true });
    expect((await sessionsOf(branchId)).map((s) => s.id)).toEqual([sessionId]);
  });

  test("move: a resend succeeds; a stale source table moves nothing", async () => {
    const { branchId, sessionId } = await setup(false);
    const from = (await sessionRow(sessionId)).tableId;
    const t2 = await secondTable(branchId, "T2");
    const t3 = await secondTable(branchId, "T3");
    const move = { sessionId, toTableId: t2, fromTableId: from };
    expect(await send("move", branchId, move)).toMatchObject({ ok: true });
    expect(await send("move", branchId, move)).toMatchObject({ ok: true });
    expect((await sessionRow(sessionId)).tableId).toBe(t2);
    expect((await blocksOf(t2)).filter((b) => b.active)).toHaveLength(1);
    // 另一台还看着它在原桌，要挪去 T3。
    expect(await send("move", branchId, { sessionId, toTableId: t3, fromTableId: from })).toMatchObject({ ok: false, error: "badState" });
    expect((await sessionRow(sessionId)).tableId).toBe(t2);
    expect(await blocksOf(t3)).toEqual([]);
    expect(await send("move", branchId, { sessionId, toTableId: t3 })).toMatchObject({ ok: false, error: "invalid" });
  });

  test("extend: resends and simultaneous taps add 30 minutes once", async () => {
    const { branchId, sessionId } = await setup(false);
    const seen = await endOf(sessionId);
    const body = { sessionId, expectedEndAt: seen };
    const both = await Promise.all([send("extend", branchId, body), send("extend", branchId, body)]);
    expect(both.map((r) => r.ok)).toEqual([true, true]);
    expect(await send("extend", branchId, body)).toMatchObject({ ok: true });
    const once = await endOf(sessionId);
    expect(once).toBe(seen + 30 * 60_000);
    expect(await send("extend", branchId, { sessionId, expectedEndAt: once })).toMatchObject({ ok: true }); // 看到新时间再点才再延
    expect(await endOf(sessionId)).toBe(once + 30 * 60_000);
    expect(await send("extend", branchId, { sessionId })).toMatchObject({ ok: false, error: "invalid" });
  });

  test("close without payment: resends record the walk-out once and never fail because it is already closed", async () => {
    const { branchId, sessionId } = await setup(false);
    await order(sessionId, { served: false });
    staffNow.role = "branch_manager";
    expect(await close(branchId, sessionId, true, true)).toMatchObject({ ok: true });
    const closedAt = (await sessionRow(sessionId)).closedAt;
    expect(await close(branchId, sessionId, true, true)).toMatchObject({ ok: true });
    staffNow.role = "branch_staff";
    expect(await close(branchId, sessionId)).toMatchObject({ ok: true }); // 同事的平板上还是「用餐中」
    await clear(branchId, sessionId);
    expect(await close(branchId, sessionId, true, true)).toMatchObject({ ok: true });
    expect(await closuresOf(sessionId)).toHaveLength(1);
    expect((await sessionRow(sessionId)).closedAt).toEqual(closedAt);
  });

  test("clear and resolve: the second time is a success and changes nothing", async () => {
    const { branchId, sessionId } = await setup(false);
    await setServiceRequest(sessionId, "help", true);
    const [asked] = await db.select().from(serviceRequests).where(eq(serviceRequests.sessionId, sessionId));
    expect(await send("resolve", branchId, { requestId: asked!.id })).toMatchObject({ ok: true });
    const [done] = await db.select().from(serviceRequests).where(eq(serviceRequests.id, asked!.id));
    expect(await send("resolve", branchId, { requestId: asked!.id })).toMatchObject({ ok: true });
    expect((await db.select().from(serviceRequests).where(eq(serviceRequests.id, asked!.id)))[0]).toEqual(done);

    await close(branchId, sessionId);
    expect(await clear(branchId, sessionId)).toMatchObject({ ok: true });
    const cleared = await sessionRow(sessionId);
    expect(await clear(branchId, sessionId)).toMatchObject({ ok: true });
    expect(await sessionRow(sessionId)).toEqual(cleared);
  });

  test("pay: a resend says already paid; one bill, paid once, closed once", async () => {
    const { branchId, sessionId } = await setup(false);
    await order(sessionId);
    expect(await pay(branchId, sessionId, "cash", 480)).toMatchObject({ ok: true, alreadyPaid: false });
    const [bill] = await billsOf(sessionId);
    const closedAt = (await sessionRow(sessionId)).closedAt;
    expect(await pay(branchId, sessionId, "cash", 480)).toMatchObject({ ok: true, alreadyPaid: true });
    await clear(branchId, sessionId);
    expect(await pay(branchId, sessionId, "cash", 480)).toMatchObject({ ok: true, alreadyPaid: true });
    expect(await billsOf(sessionId)).toEqual([bill]);
    expect((await sessionRow(sessionId)).closedAt).toEqual(closedAt);
  });

  test("pay: a colleague took the money with dishes still out; mine says already paid instead of asking about the dishes", async () => {
    const { branchId, sessionId } = await setup(false);
    await order(sessionId, { served: false });
    expect(await pay(branchId, sessionId, "card", 480, true)).toMatchObject({ ok: true });
    expect(await pay(branchId, sessionId, "cash", 480)).toMatchObject({ ok: true, alreadyPaid: true, bill: { paymentMethod: "card" } });
    expect(await close(branchId, sessionId)).toMatchObject({ ok: true }); // 关台同样不再问
  });
});

describe("two staff on the same table at the same moment", () => {
  test("open / open: one wins, the other is told the table is taken", async () => {
    const { branchId } = await setup(false);
    const t2 = await secondTable(branchId);
    const both = await Promise.all([open(branchId, t2), open(branchId, t2)]);
    expect(both.map((r) => (r.ok ? "ok" : r.error)).sort()).toEqual(["inUse", "ok"]);
    expect((await sessionsOf(branchId)).filter((s) => s.tableId === t2)).toHaveLength(1);
    expect((await blocksOf(t2)).filter((b) => b.active)).toHaveLength(1);
  });

  test("pay / pay: one paid bill, exactly one of them took the money", async () => {
    const { branchId, sessionId } = await setup(false);
    await order(sessionId);
    const both = await Promise.all([pay(branchId, sessionId, "cash", 480), pay(branchId, sessionId, "card", 480)]);
    expect(both.map((r) => r.ok && r.alreadyPaid).sort()).toEqual([false, true]);
    expect((await billsOf(sessionId)).map((b) => b.status)).toEqual(["paid"]);
    expect((await sessionRow(sessionId)).status).toBe("closed");
  });

  test("pay / close: the money is taken once and the table is never written off behind it", async () => {
    for (const force of [false, true]) {
      const { branchId, sessionId } = await setup(false);
      await order(sessionId);
      staffNow.role = force ? "branch_manager" : "branch_staff";
      const [paid, closed] = await Promise.all([pay(branchId, sessionId, "cash", 480), close(branchId, sessionId, force)]);
      expect(paid).toMatchObject({ ok: true });
      // 普通关台要么排在收款后面（成功），要么先到、因为还欠着钱被拦下。
      if (!closed.ok) expect(closed.error).toBe("unpaid");
      expect((await billsOf(sessionId)).map((b) => b.status)).toEqual(["paid"]);
      expect((await sessionRow(sessionId)).status).toBe("closed");
      // 经理强制关台先到会记一笔核销，收款之后日结按已付算，不重复列出。
      const day = await listUnpaidClosures(branchId, new Date(Date.now() - 3_600_000), new Date(Date.now() + 3_600_000));
      expect(day).toEqual([]);
    }
  });

  test("move / move: the party ends up on exactly one of the two tables", async () => {
    const { branchId, sessionId } = await setup(false);
    const from = (await sessionRow(sessionId)).tableId;
    const t2 = await secondTable(branchId, "T2");
    const t3 = await secondTable(branchId, "T3");
    const both = await Promise.all([t2, t3].map((toTableId) => send("move", branchId, { sessionId, toTableId, fromTableId: from })));
    expect(both.map((r) => (r.ok ? "ok" : r.error)).sort()).toEqual(["badState", "ok"]);
    const at = (await sessionRow(sessionId)).tableId;
    expect([t2, t3]).toContain(at);
    const active = (await Promise.all([from, t2, t3].map(blocksOf))).flat().filter((b) => b.active);
    expect(active.map((b) => b.tableId)).toEqual([at]);
  });

  test("staff order / close: either the order is refused, or the table stays open to be paid", async () => {
    for (let i = 0; i < 4; i++) {
      const { branchId, sessionId } = await setup(false);
      const [ordered, closed] = await Promise.all([
        submitStaffOrder(branchId, sessionId, { idempotencyKey: key(), items: [{ itemId: tea, options: {}, quantity: 1 }] }, null),
        close(branchId, sessionId),
      ]);
      const status = (await sessionRow(sessionId)).status;
      if (ordered.ok) {
        expect(closed).toMatchObject({ ok: false });
        expect(status).toBe("open");
      } else {
        expect(ordered.reason).toBe("closed");
        expect(closed.ok).toBe(true);
        expect(status).toBe("closed");
      }
      expect(await closuresOf(sessionId)).toEqual([]);
    }
  });

  test("clear / clear: both succeed, cleared once", async () => {
    const { branchId, sessionId } = await setup(false);
    await close(branchId, sessionId);
    const both = await Promise.all([clear(branchId, sessionId), clear(branchId, sessionId)]);
    expect(both.map((r) => r.ok)).toEqual([true, true]);
    expect((await sessionRow(sessionId)).status).toBe("cleared");
  });
});
