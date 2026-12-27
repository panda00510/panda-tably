import { eq, inArray, like, or } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import {
  AreaNotFoundError,
  createArea,
  createTable,
  deleteArea,
  extendBlockEnd,
  getBlock,
  listAreas,
  listTables,
  moveTable,
  placeTable,
  regenerateQrToken,
  TableNotFoundError,
  updateArea,
  updateTable,
} from "@/modules/branch-tables";
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createBranch, replaceWeeklyHours } from "@/modules/branches";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createCategory, createItem } from "@/modules/hq-menu";
import { menuCategories, menuItems } from "@/modules/hq-menu/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { notificationOutbox } from "@/modules/notifications/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import {
  acknowledgeCancellations,
  addCartLine,
  BlockNotUsableError,
  cancelOrderLine,
  clearSession,
  closeSession,
  extendSession,
  getCart,
  getFloor,
  guestRequest,
  guestSetQuantity,
  listKitchenTickets,
  listLiveSessions,
  listOrders,
  listStaffOrders,
  listUnservedBatches,
  markBatchServed,
  markLineServed,
  moveSession,
  openTable,
  resolveRequest,
  SessionNotFoundError,
  setTableActiveGuarded,
  submitCart,
  submitStaffOrder,
  undoBatchServed,
  undoLineServed,
} from "@/modules/qr-ordering";
import { orderBatches, tableSessions } from "@/modules/qr-ordering/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import {
  addToWaitlist,
  cancelReservation,
  changeReservationTable,
  changeReservationTime,
  completeReservationForSession,
  createReservationByStaff,
  getRescheduleSlots,
  getTableOptions,
  getWaitlist,
  leaveWaitlist,
  listReservations,
  markNoShow,
  seatFromWaitlist,
  seatReservation,
  updateReservationDetails,
  updateTableGuarded,
} from "@/modules/reservation";
import { reservations } from "@/modules/reservation/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据

// 多门店隔离：拿 A 店的 branchId，带上 B 店的桌 / 会话 / 订座 / 候位 / 菜行 id，一律拒绝，且 B 店原样不动。

const suffix = Math.random().toString(36).slice(2, 8);
const at = (hhmm: string) => new Date(`2026-12-18T${hhmm}:00+08:00`); // 周五
const NOW = at("19:00");
let n = 0;
const key = () => `xb-${suffix}-${++n}`;
const branchIds: number[] = [];
const phone = () => `+65${86_000_000 + Math.floor(Math.random() * 1_000_000)}`;
let categoryId = 0;

/** 一家店：T1 开着台并下了单、购物车里还有一行、叫了服务员；T2 空着；一条 21:00 的订座；一组候位。 */
async function setup(itemId: number) {
  const { id: branchId } = await createBranch({ slug: `xb-${suffix}-${branchIds.length}`, name: { en: "Cross branch" } });
  branchIds.push(branchId);
  await replaceWeeklyHours(branchId, [{ weekday: 5, opensAt: "18:00", closesAt: "23:00" }]);
  const area = await createArea(branchId, { name: { en: "Hall" } });
  const t1 = await createTable(branchId, { areaId: area.id, code: "T1", capacityMax: 4 });
  const t2 = await createTable(branchId, { areaId: area.id, code: "T2", capacityMax: 4 });
  const session = await openTable(branchId, { tableId: t1.id, durationMinutes: 60 }, NOW);
  const first = await addCartLine(session.id, { itemId, clientKey: key() });
  await submitCart(session.id, { expectedVersion: first.version, idempotencyKey: key() });
  const cartLineId = (await addCartLine(session.id, { itemId, clientKey: key() })).lines[0]!.id;
  await guestRequest(t1.qrToken, undefined, { kind: "bill", on: true, clientId: key(), seq: 1 });
  const booked = await createReservationByStaff(
    { branchId, startAt: at("21:00"), partySize: 2, guestName: "Booked", phone: phone(), locale: "en", idempotencyKey: key(), tableId: t2.id },
    { now: NOW },
  );
  if (!booked.ok) throw new Error(booked.reason);
  await addToWaitlist(branchId, { name: "Lim", partySize: 2, phone: "", note: "", key: key() }, { now: NOW });
  const [batch] = await listOrders(session.id);
  return {
    branchId,
    area,
    t1,
    t2,
    session,
    cartLineId,
    batchId: batch!.id,
    lineId: batch!.lines[0]!.id,
    requestId: (await getFloor(branchId, NOW)).tables.find((t) => t.id === t1.id)!.requests![0]!.id,
    reservationId: booked.reservation.id,
    entryId: (await getWaitlist(branchId, NOW)).entries[0]!.id,
  };
}

type Shop = Awaited<ReturnType<typeof setup>>;
let a: Shop;
let b: Shop;

/** B 店看得见的全部现场状态。 */
const snapshot = async (s: Shop) => ({
  areas: await listAreas(s.branchId),
  tables: await listTables(s.branchId, { includeArchived: true }),
  sessions: await listLiveSessions(s.branchId),
  block: await getBlock(s.branchId, s.session.blockId!),
  floor: await getFloor(s.branchId, NOW),
  cart: await getCart(s.session.id),
  orders: await listStaffOrders(s.branchId, s.session.id),
  kitchen: await listKitchenTickets(s.branchId, NOW),
  reservations: await listReservations(s.branchId, { from: at("00:00"), to: at("23:59") }),
  waitlist: await getWaitlist(s.branchId, NOW),
});
let before: Awaited<ReturnType<typeof snapshot>>;

beforeAll(async () => {
  categoryId = (await createCategory({ name: { en: `Cross branch ${suffix}` } })).id;
  const itemId = (await createItem({ categoryId, name: { en: "Rice" }, priceCents: 500 })).id;
  a = await setup(itemId);
  b = await setup(itemId);
  before = await snapshot(b);
});

afterAll(async () => {
  if (branchIds.length) {
    const resv = await db.select({ id: reservations.id }).from(reservations).where(inArray(reservations.branchId, branchIds));
    if (resv.length) await db.delete(notificationOutbox).where(or(...resv.map((r) => like(notificationOutbox.dedupeKey, `reservation:${r.id}:%`))));
    await db.delete(reservations).where(inArray(reservations.branchId, branchIds));
    const sessions = await db.select({ id: tableSessions.id }).from(tableSessions).where(inArray(tableSessions.branchId, branchIds));
    if (sessions.length) await db.delete(orderBatches).where(inArray(orderBatches.sessionId, sessions.map((s) => s.id)));
    await db.delete(tableSessions).where(inArray(tableSessions.branchId, branchIds));
    const tables = await db.select({ id: diningTables.id }).from(diningTables).where(inArray(diningTables.branchId, branchIds));
    if (tables.length) await db.delete(tableBlocks).where(inArray(tableBlocks.tableId, tables.map((t) => t.id)));
    await db.delete(diningTables).where(inArray(diningTables.branchId, branchIds));
    for (const id of branchIds) await db.delete(branches).where(eq(branches.id, id));
  }
  await db.delete(menuItems).where(eq(menuItems.categoryId, categoryId));
  await db.delete(menuCategories).where(eq(menuCategories.id, categoryId));
  await pool.end();
});

describe("A 店拿 B 店的 id", () => {
  const notFound = { ok: false, reason: "not_found" };

  test("桌台和区域", async () => {
    const input = { areaId: a.area.id, code: "X1", capacityMax: 1 };
    await expect(createTable(a.branchId, { ...input, areaId: b.area.id })).rejects.toThrow(AreaNotFoundError);
    await expect(updateTable(a.branchId, a.t2.id, { ...input, areaId: b.area.id })).rejects.toThrow(AreaNotFoundError);
    expect(await updateTable(a.branchId, b.t1.id, input)).toBeNull();
    expect(await updateTableGuarded(a.branchId, b.t2.id, input)).toBeNull();
    expect(await updateArea(a.branchId, b.area.id, { name: { en: "X" } })).toBeNull();
    expect(await deleteArea(a.branchId, b.area.id)).toBe(false);
    expect(await moveTable(a.branchId, b.t1.id, { x: 5, y: 5 })).toBeNull();
    expect(await placeTable(a.branchId, b.t1.id)).toBeNull();
    expect(await regenerateQrToken(a.branchId, b.t1.id)).toBeNull();
    expect(await setTableActiveGuarded(a.branchId, b.t2.id, false)).toBe(false);
    expect(await extendBlockEnd(a.branchId, b.session.blockId!, at("22:00"))).toBeNull();
  });

  test("开台、换桌、延长、关台、清台", async () => {
    await expect(openTable(a.branchId, { tableId: b.t2.id }, NOW)).rejects.toThrow(TableNotFoundError);
    const theirs = (await listReservations(b.branchId, { from: at("00:00"), to: at("23:59") }))[0]!;
    await expect(openTable(a.branchId, { tableId: theirs.table!.id, blockId: b.session.blockId! }, NOW)).rejects.toThrow(TableNotFoundError);
    await expect(openTable(a.branchId, { tableId: a.t2.id, blockId: b.session.blockId! }, NOW)).rejects.toThrow(BlockNotUsableError);
    await expect(moveSession(a.branchId, a.session.id, b.t2.id, NOW)).rejects.toThrow(TableNotFoundError);
    await expect(moveSession(a.branchId, b.session.id, a.t2.id, NOW)).rejects.toThrow(SessionNotFoundError);
    for (const op of [extendSession, closeSession, clearSession]) await expect(op(a.branchId, b.session.id, NOW)).rejects.toThrow(SessionNotFoundError);
  });

  test("代点、退菜、出菜、服务请求、客人购物车", async () => {
    const items = [{ itemId: (await listOrders(a.session.id))[0]!.lines[0]!.itemId, quantity: 1, options: {}, note: "" }];
    expect(await submitStaffOrder(a.branchId, b.session.id, { items, idempotencyKey: key() }, null)).toEqual(notFound);
    expect(await listStaffOrders(a.branchId, b.session.id)).toEqual([]);
    expect(await listUnservedBatches(a.branchId, b.session.id)).toEqual([]);
    const cancel = { lineId: b.lineId, quantity: 1, expectedRemaining: 1, reason: "other" as const, note: "x", requestKey: key() };
    for (const sessionId of [a.session.id, b.session.id])
      expect(await db.transaction((tx) => cancelOrderLine(tx, a.branchId, sessionId, cancel, { staffId: null, canCancelServed: true }, NOW))).toEqual(notFound);
    for (const op of [markBatchServed, undoBatchServed]) expect(await op(a.branchId, b.batchId)).toEqual(notFound);
    for (const op of [markLineServed, undoLineServed]) expect(await op(a.branchId, b.lineId)).toEqual(notFound);
    expect(await acknowledgeCancellations(a.branchId, b.lineId, 2 ** 31 - 1)).toEqual(notFound);
    await expect(resolveRequest(a.branchId, b.requestId, null)).rejects.toThrow("Service request");
    await guestSetQuantity(a.t1.qrToken, undefined, b.cartLineId, 0); // A 桌的码删 B 桌的购物车行
  });

  test("订座和候位", async () => {
    expect(await changeReservationTable(a.branchId, b.reservationId, a.t2.id)).toEqual(notFound);
    expect(await changeReservationTable(a.branchId, a.reservationId, b.t1.id)).toEqual(notFound);
    expect(await updateReservationDetails(a.branchId, b.reservationId, { partySize: 4, guestName: "X", phone: phone(), note: "" })).toEqual(notFound);
    expect(await changeReservationTime(a.branchId, b.reservationId, at("21:30"), { now: NOW })).toEqual(notFound);
    for (const op of [cancelReservation, markNoShow, seatReservation]) expect(await op(a.branchId, b.reservationId, { now: at("21:05") })).toEqual(notFound);
    expect(await getTableOptions(a.branchId, b.reservationId)).toEqual([]);
    expect(await getRescheduleSlots(a.branchId, b.reservationId, "2026-12-18", NOW)).toEqual([]);
    await completeReservationForSession(a.branchId, b.session.id);
    const staff = { branchId: a.branchId, startAt: at("20:00"), partySize: 2, guestName: "X", phone: phone(), locale: "en", idempotencyKey: key(), tableId: b.t1.id };
    expect(await createReservationByStaff(staff, { now: NOW })).toMatchObject({ ok: false, reason: "slot_taken" });

    expect(await seatFromWaitlist(a.branchId, b.entryId, a.t2.id, { now: NOW })).toEqual(notFound);
    expect(await seatFromWaitlist(a.branchId, a.entryId, b.t2.id, { now: NOW })).toEqual(notFound);
    expect(await leaveWaitlist(a.branchId, b.entryId, { now: NOW })).toEqual(notFound);
  });

  test("以上全部做完，B 店原样", async () => {
    expect(await snapshot(b)).toEqual(before);
  });
});
