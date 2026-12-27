import { eq, inArray, like, or } from "drizzle-orm";
import { afterAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { createArea, createTable, getActiveBlockByRef, getTable, listBlocks, TableTooSmallError } from "@/modules/branch-tables";
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createBranch, replaceWeeklyHours } from "@/modules/branches";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { notificationOutbox } from "@/modules/notifications/schema"; // eslint-disable-line no-restricted-imports -- 测试断言通知在同一事务里入队
import { renderMessage } from "@/modules/notifications";
import { BlockNotUsableError, clearSession, closeSession, moveSession, openTable, TableBookedError, TableInUseError } from "@/modules/qr-ordering";
import { tableSessions } from "@/modules/qr-ordering/schema"; // eslint-disable-line no-restricted-imports -- 测试直接查会话、清理数据
import { createReservation, createReservationByStaff, type CreateReservationResult } from "./create";
import {
  cancelReservation,
  changeReservationTable,
  changeReservationTime,
  completeEndedSeatedReservations,
  completeReservationForSession,
  getRescheduleSlots,
  getStaffBookingSlots,
  getStaffFloor,
  getTableOptions,
  listReservationsOnDate,
  markNoShow,
  seatReservation,
  updateTableGuarded,
  type ManageResult,
  updateReservationDetails,
} from "./manage";
import { DEFAULT_BOOKING_RULES } from "./rules";
import { reservations } from "./schema";
import { updateBookingRules } from "./service";

const suffix = Math.random().toString(36).slice(2, 8);
const branchIds: number[] = [];

afterAll(async () => {
  if (branchIds.length) {
    const resv = await db.select({ id: reservations.id }).from(reservations).where(inArray(reservations.branchId, branchIds));
    if (resv.length) await db.delete(notificationOutbox).where(or(...resv.map((r) => like(notificationOutbox.dedupeKey, `reservation:${r.id}:%`))));
    await db.delete(reservations).where(inArray(reservations.branchId, branchIds)); // 先于会话：reservations.session_id 外键 restrict
    await db.delete(tableSessions).where(inArray(tableSessions.branchId, branchIds));
    const tables = await db.select({ id: diningTables.id }).from(diningTables).where(inArray(diningTables.branchId, branchIds));
    if (tables.length)
      await db.delete(tableBlocks).where(
        inArray(
          tableBlocks.tableId,
          tables.map((t) => t.id),
        ),
      );
    await db.delete(diningTables).where(inArray(diningTables.branchId, branchIds));
    for (const id of branchIds) await db.delete(branches).where(eq(branches.id, id));
  }
  await pool.end();
});

const NOW = new Date("2026-12-14T12:00:00+08:00"); // 周一；2026-12-18 是周五
const FRIDAY = { weekday: 5, opensAt: "18:00", closesAt: "22:00" };
const at = (hhmm: string, date = "2026-12-18") => new Date(`${date}T${hhmm}:00+08:00`);
const DAY = "2026-12-18";

const base = 80_000_000 + Math.floor(Math.random() * 9_000_000);
let counter = 0;
const nextPhone = () => `+65${base + ++counter * 7}`;
const nextKey = () => `key-${suffix}-${++counter}`;

/** 新门店：周五 18:00–22:00，用餐 60 分钟，无缓冲、无最短提前量；capacities 给每张桌的容量（T1、T2…）。 */
async function setup(capacities: number[] = [2, 4], over: Partial<typeof DEFAULT_BOOKING_RULES> = {}, hours = FRIDAY) {
  const branch = await createBranch({ slug: `mng-${suffix}-${branchIds.length}`, name: { en: "Manage test", zh: "管理测试" } });
  branchIds.push(branch.id);
  await replaceWeeklyHours(branch.id, [hours]);
  await updateBookingRules(branch.id, { ...DEFAULT_BOOKING_RULES, turnoverMinutes: 0, durationMinutes: 60, minLeadMinutes: 0, ...over });
  const area = await createArea(branch.id, { name: { en: "Hall" } });
  const tables = [];
  for (const [i, capacityMax] of capacities.entries()) tables.push(await createTable(branch.id, { areaId: area.id, code: `T${i + 1}`, capacityMax }));
  return { branchId: branch.id, tables };
}

const okOf = (r: CreateReservationResult) => {
  if (!r.ok) throw new Error(`expected ok, got ${r.reason}`);
  return r;
};
const book = async (branchId: number, hhmm: string, over: Record<string, unknown> = {}) =>
  okOf(
    await createReservation(
      { branchId, startAt: at(hhmm), partySize: 2, guestName: "Alex Tan", phone: nextPhone(), locale: "en", idempotencyKey: nextKey(), ...over },
      { now: NOW },
    ),
  );
const succeeded = (r: ManageResult) => {
  if (!r.ok) throw new Error(`expected ok, got ${r.reason}`);
  return r;
};
const reasonOf = (r: ManageResult) => (r.ok ? "ok" : r.reason);
const blockOf = (branchId: number, id: number) => getActiveBlockByRef(branchId, "reservation", id);
const statusOf = async (id: number) => (await db.select().from(reservations).where(eq(reservations.id, id)))[0]!;
const outboxOf = (id: number) => db.select().from(notificationOutbox).where(like(notificationOutbox.dedupeKey, `reservation:${id}:%`));
const allBlocks = (branchId: number, tableId: number) =>
  listBlocks(branchId, { start: at("00:00"), end: at("23:59") }, { includeReleased: true }).then((bs) => bs.filter((b) => b.tableId === tableId));
const liveSessions = (tableId: number) => db.select().from(tableSessions).where(eq(tableSessions.tableId, tableId));

describe("listReservationsOnDate", () => {
  test("lists the branch-local day in time order with the held table; cancelled bookings keep their old table", async () => {
    const { branchId, tables } = await setup([2, 4]);
    const late = await book(branchId, "20:00");
    const early = await book(branchId, "18:00", { partySize: 3 });
    const cancelled = await book(branchId, "19:00");
    await cancelReservation(branchId, cancelled.reservation.id, { now: NOW });

    const rows = await listReservationsOnDate(branchId, DAY);
    expect(rows.map((r) => r.id)).toEqual([early.reservation.id, cancelled.reservation.id, late.reservation.id]);
    expect(rows[0]).toMatchObject({ status: "confirmed", partySize: 3, table: { id: tables[1]!.id, code: "T2" }, startAt: at("18:00").getTime(), endAt: at("19:00").getTime() });
    expect(rows[1]).toMatchObject({ status: "cancelled", table: { code: "T1" } }); // 释放了，但还看得到原来的桌
    expect(await listReservationsOnDate(branchId, "2026-12-19")).toEqual([]);
    expect(await listReservationsOnDate(branchId + 99_999, DAY)).toEqual([]);
  });

  test("never shows another branch's bookings", async () => {
    const a = await setup([2]);
    const b = await setup([2]);
    await book(a.branchId, "19:00");
    expect(await listReservationsOnDate(b.branchId, DAY)).toEqual([]);
  });
});

describe("cancelReservation", () => {
  test("releases the table so the slot can be booked again, and queues a localized cancellation in the same transaction", async () => {
    const { branchId, tables } = await setup([2]);
    const r = await book(branchId, "19:00", { locale: "zh", guestName: "陈小明" });
    const res = succeeded(await cancelReservation(branchId, r.reservation.id, { now: NOW }));
    expect(res).toMatchObject({ changed: true, reservation: { status: "cancelled" } });
    expect(await blockOf(branchId, r.reservation.id)).toBeNull();
    expect((await allBlocks(branchId, tables[0]!.id))[0]!.active).toBe(false); // 记录保留

    const again = okOf(await createReservation({ branchId, startAt: at("19:00"), partySize: 2, guestName: "Next", phone: nextPhone(), locale: "en", idempotencyKey: nextKey() }, { now: NOW }));
    expect(again.tableId).toBe(tables[0]!.id);

    const mail = (await outboxOf(r.reservation.id)).filter((m) => m.template === "reservation_cancelled");
    expect(mail).toHaveLength(1);
    expect(mail[0]).toMatchObject({ recipient: r.reservation.phone, locale: "zh" });
    expect(renderMessage("reservation_cancelled", "zh", mail[0]!.params as never)).toContain("已取消");
    expect(renderMessage("reservation_cancelled", "en", mail[0]!.params as never)).toContain("cancelled");
  });

  test("is idempotent, refuses seated bookings, and cannot reach another branch's booking", async () => {
    const { branchId } = await setup([2]);
    const other = await setup([2]);
    const r = await book(branchId, "19:00");
    await cancelReservation(branchId, r.reservation.id, { now: NOW });
    expect(succeeded(await cancelReservation(branchId, r.reservation.id, { now: NOW })).changed).toBe(false);
    expect((await outboxOf(r.reservation.id)).filter((m) => m.template === "reservation_cancelled")).toHaveLength(1);

    const s = await book(branchId, "20:00");
    succeeded(await seatReservation(branchId, s.reservation.id, { now: at("19:55") }));
    expect(reasonOf(await cancelReservation(branchId, s.reservation.id, { now: at("19:56") }))).toBe("bad_state");
    expect(reasonOf(await cancelReservation(other.branchId, s.reservation.id, { now: NOW }))).toBe("not_found");
    expect((await statusOf(s.reservation.id)).status).toBe("seated");
  });

  test("does not message the guest when the booking time has already passed", async () => {
    const { branchId } = await setup([2]);
    const r = await book(branchId, "19:00");
    succeeded(await cancelReservation(branchId, r.reservation.id, { now: at("19:30") }));
    expect((await outboxOf(r.reservation.id)).filter((m) => m.template === "reservation_cancelled")).toHaveLength(0);
  });
});

describe("markNoShow", () => {
  test("only after the booking time; releases the table; idempotent; terminal states refuse", async () => {
    const { branchId } = await setup([2]);
    const r = await book(branchId, "19:00");
    expect(reasonOf(await markNoShow(branchId, r.reservation.id, { now: at("18:59") }))).toBe("not_started");
    expect((await statusOf(r.reservation.id)).status).toBe("confirmed");

    expect(succeeded(await markNoShow(branchId, r.reservation.id, { now: at("19:20") })).reservation.status).toBe("no_show");
    expect(await blockOf(branchId, r.reservation.id)).toBeNull();
    expect(succeeded(await markNoShow(branchId, r.reservation.id, { now: at("19:21") })).changed).toBe(false);
    expect(reasonOf(await cancelReservation(branchId, r.reservation.id, { now: at("19:22") }))).toBe("bad_state");
    expect((await outboxOf(r.reservation.id)).filter((m) => m.template === "reservation_cancelled")).toHaveLength(0);
  });
});

describe("changeReservationTable", () => {
  test("grabs the new table for the same period, then releases the old one", async () => {
    const { branchId, tables } = await setup([2, 4]);
    const r = await book(branchId, "19:00");
    const before = (await blockOf(branchId, r.reservation.id))!;
    expect(before.tableId).toBe(tables[0]!.id);

    succeeded(await changeReservationTable(branchId, r.reservation.id, tables[1]!.id));
    const after = (await blockOf(branchId, r.reservation.id))!;
    expect(after.tableId).toBe(tables[1]!.id);
    expect(after.during).toEqual(before.during);
    expect((await allBlocks(branchId, tables[0]!.id)).filter((b) => b.active)).toHaveLength(0);
    expect(succeeded(await changeReservationTable(branchId, r.reservation.id, tables[1]!.id)).changed).toBe(false);
  });

  test("a table held by another booking, too small, or not in this branch is refused and nothing changes", async () => {
    const { branchId, tables } = await setup([2, 2, 4]);
    const other = await setup([4]);
    const a = await book(branchId, "19:00", { partySize: 2 });
    await book(branchId, "19:30", { partySize: 2 }); // 占 T2（T1 被 a 占着，19:30 与 a 重叠）
    const big = await book(branchId, "19:00", { partySize: 4 });
    expect(reasonOf(await changeReservationTable(branchId, a.reservation.id, tables[1]!.id))).toBe("table_taken");
    expect(reasonOf(await changeReservationTable(branchId, big.reservation.id, tables[0]!.id))).toBe("table_too_small");
    expect(reasonOf(await changeReservationTable(branchId, a.reservation.id, other.tables[0]!.id))).toBe("not_found");
    expect((await blockOf(branchId, a.reservation.id))!.tableId).toBe(tables[0]!.id);
    expect((await blockOf(branchId, big.reservation.id))!.tableId).toBe(tables[2]!.id);
  });

  test("table options exclude the current table, small tables and busy tables", async () => {
    const { branchId, tables } = await setup([2, 4, 4, 6]);
    const r = await book(branchId, "19:00", { partySize: 3 }); // → T2（4 座）
    await book(branchId, "19:00", { partySize: 4 }); // → T3
    const options = await getTableOptions(branchId, r.reservation.id);
    expect(options.map((o) => o.code)).toEqual(["T4"]);
    expect(options[0]).toMatchObject({ id: tables[3]!.id, capacityMax: 6, areaName: { en: "Hall" } });
  });
});

describe("changeReservationTime", () => {
  test("shifting by half an hour on the only table works even though it overlaps its own old slot", async () => {
    const { branchId, tables } = await setup([2]);
    const r = await book(branchId, "19:00");
    const res = succeeded(await changeReservationTime(branchId, r.reservation.id, at("19:30"), { now: NOW }));
    expect(res.reservation.startAt).toEqual(at("19:30"));
    expect(res.reservation.endAt).toEqual(at("20:30"));
    const block = (await blockOf(branchId, r.reservation.id))!;
    expect(block.tableId).toBe(tables[0]!.id);
    expect(block.during).toEqual({ start: at("19:30"), end: at("20:30") });
    expect((await allBlocks(branchId, tables[0]!.id)).filter((b) => b.active)).toHaveLength(1);

    const mail = (await outboxOf(r.reservation.id)).filter((m) => m.template === "reservation_rescheduled");
    expect(mail).toHaveLength(1);
    expect(renderMessage("reservation_rescheduled", "en", mail[0]!.params as never)).toMatch(/7:30\s?pm/i);
    expect(succeeded(await changeReservationTime(branchId, r.reservation.id, at("19:30"), { now: NOW })).changed).toBe(false);
  });

  test("back and forth A→B→A→B messages the guest every time, ending on the time they really have", async () => {
    const { branchId } = await setup([2]);
    const r = await book(branchId, "19:00");
    for (const time of ["20:00", "19:00", "20:00"]) succeeded(await changeReservationTime(branchId, r.reservation.id, at(time), { now: NOW }));
    succeeded(await changeReservationTime(branchId, r.reservation.id, at("20:00"), { now: NOW })); // 重复提交不多发
    const mail = (await outboxOf(r.reservation.id)).filter((m) => m.template === "reservation_rescheduled").sort((a, b) => a.id - b.id);
    expect(mail.map((m) => m.params.startAt)).toEqual(["20:00", "19:00", "20:00"].map((time) => at(time).toISOString()));
  });

  test("moves to another table when the original is busy at the new time", async () => {
    const { branchId, tables } = await setup([2, 2]);
    const r = await book(branchId, "19:00"); // T1
    await book(branchId, "20:00"); // T1 在 20:00 被占
    succeeded(await changeReservationTime(branchId, r.reservation.id, at("20:00"), { now: NOW }));
    expect((await blockOf(branchId, r.reservation.id))!.tableId).toBe(tables[1]!.id);
    expect((await allBlocks(branchId, tables[0]!.id)).filter((b) => b.active && b.refId === r.reservation.id)).toHaveLength(0);
  });

  test("a taken time is refused with nearby alternatives, and the booking stays exactly as it was", async () => {
    const { branchId, tables } = await setup([2]);
    const r = await book(branchId, "19:00");
    await book(branchId, "20:30");
    const res = await changeReservationTime(branchId, r.reservation.id, at("20:30"), { now: NOW });
    expect(res).toMatchObject({ ok: false, reason: "slot_taken" });
    if (res.ok || res.reason !== "slot_taken") throw new Error("unreachable");
    expect(res.alternatives).toHaveLength(3);
    expect(res.alternatives.map((d) => d.getTime())).toContain(at("19:30").getTime()); // 自己原来的占用不算「被占」
    expect(res.alternatives.map((d) => d.getTime())).not.toContain(at("20:30").getTime());

    expect((await statusOf(r.reservation.id)).startAt).toEqual(at("19:00"));
    const block = (await blockOf(branchId, r.reservation.id))!;
    expect(block.tableId).toBe(tables[0]!.id);
    expect(block.during.start).toEqual(at("19:00"));
    expect((await outboxOf(r.reservation.id)).filter((m) => m.template === "reservation_rescheduled")).toHaveLength(0);
  });

  test("times that are never bookable are refused; staff are not held to the guest min-lead rule", async () => {
    const { branchId } = await setup([2], { minLeadMinutes: 600 });
    const r = await book(branchId, "21:00");
    for (const bad of [at("19:10"), at("17:30"), at("21:30"), at("19:00", "2026-12-19"), at("19:00", "2026-12-11")])
      expect(reasonOf(await changeReservationTime(branchId, r.reservation.id, bad, { now: NOW }))).toBe("slot_unavailable");
    // 距离现在只有 5 分钟：食客订不了（最短提前量 10 小时），员工代客改约可以
    succeeded(await changeReservationTime(branchId, r.reservation.id, at("19:00"), { now: at("18:55") }));
    // 但不能改到过去
    expect(reasonOf(await changeReservationTime(branchId, r.reservation.id, at("18:30"), { now: at("18:55") }))).toBe("slot_unavailable");
  });

  test("reschedule slots follow the calendar day: a Friday-night 00:30 shows up on Saturday, not on Friday", async () => {
    const { branchId } = await setup([2], {}, { weekday: 5, opensAt: "18:00", closesAt: "02:00" });
    const r = await book(branchId, "19:00");
    const fri = (await getRescheduleSlots(branchId, r.reservation.id, DAY, NOW)).map((d) => d.getTime());
    const sat = (await getRescheduleSlots(branchId, r.reservation.id, "2026-12-19", NOW)).map((d) => d.getTime());
    expect(fri).toContain(at("23:30").getTime());
    expect(fri).not.toContain(at("00:30", "2026-12-19").getTime());
    expect(sat).toEqual([at("00:00", "2026-12-19"), at("00:30", "2026-12-19"), at("01:00", "2026-12-19")].map((d) => d.getTime()));
    // 凌晨的时间格可以真的改过去
    succeeded(await changeReservationTime(branchId, r.reservation.id, at("00:30", "2026-12-19"), { now: NOW }));
    // 列表按营业日：周五晚的 00:30 仍在周五那页
    expect((await listReservationsOnDate(branchId, "2026-12-18")).map((x) => x.id)).toEqual([r.reservation.id]);
  });

  test("after midnight, staff can still book and move to tonight's remaining slots", async () => {
    const { branchId } = await setup([2, 4], {}, { weekday: 5, opensAt: "18:00", closesAt: "03:00" });
    const r = await book(branchId, "19:00");
    const now = { now: at("00:10", "2026-12-19") }; // 周六凌晨，营业日仍是周五
    expect(await getStaffBookingSlots(branchId, "2026-12-19", 2, now.now)).toContainEqual(at("01:00", "2026-12-19"));
    const staff = { branchId, startAt: at("01:00", "2026-12-19"), partySize: 2, guestName: "Walk Late", phone: nextPhone(), locale: "en", idempotencyKey: nextKey() };
    expect(await createReservationByStaff(staff, now)).toMatchObject({ ok: true });
    succeeded(await changeReservationTime(branchId, r.reservation.id, at("01:30", "2026-12-19"), now));
  });

  test("an old booking keeps its own dining time: slots and checks use it, not today's rule", async () => {
    const { branchId } = await setup([2], { durationMinutes: 90 });
    const r = await book(branchId, "18:00");
    await updateBookingRules(branchId, { ...DEFAULT_BOOKING_RULES, turnoverMinutes: 0, durationMinutes: 60, minLeadMinutes: 0 });
    const slots = await getRescheduleSlots(branchId, r.reservation.id, DAY, NOW);
    expect(slots.at(-1)).toEqual(at("20:30")); // 90 分钟要在 22:00 前吃完
    expect(reasonOf(await changeReservationTime(branchId, r.reservation.id, at("21:00"), { now: NOW }))).toBe("slot_unavailable");
    succeeded(await changeReservationTime(branchId, r.reservation.id, at("20:30"), { now: NOW }));
  });

  test("only confirmed bookings can be rescheduled; reschedule slots ignore the booking's own hold", async () => {
    const { branchId } = await setup([2]);
    const r = await book(branchId, "19:00");
    const slots = await getRescheduleSlots(branchId, r.reservation.id, DAY, NOW);
    expect(slots.map((d) => d.getTime())).toContain(at("19:30").getTime()); // 和自己的占用重叠，但可改
    expect(slots.map((d) => d.getTime())).toContain(at("19:00").getTime());
    await cancelReservation(branchId, r.reservation.id, { now: NOW });
    expect(reasonOf(await changeReservationTime(branchId, r.reservation.id, at("20:00"), { now: NOW }))).toBe("bad_state");
    expect(await getRescheduleSlots(branchId, r.reservation.id, DAY, NOW)).toEqual([]);
  });
});

describe("completeEndedSeatedReservations", () => {
  test("会话已关台 / 清台的 seated 预订补标为 completed；还在用餐的不动；不发消息；重复执行无事发生", async () => {
    const { branchId } = await setup([2, 2, 2]);
    const seatAt = async () => {
      const r = await book(branchId, "19:00");
      return succeeded(await seatReservation(branchId, r.reservation.id, { now: at("19:00") })).reservation;
    };
    const [closed, cleared, dining] = [await seatAt(), await seatAt(), await seatAt()];
    await closeSession(branchId, closed.sessionId!, at("19:30"));
    await closeSession(branchId, cleared.sessionId!, at("19:30"));
    await clearSession(branchId, cleared.sessionId!, at("19:31"));
    const sent = async () => (await Promise.all([closed, cleared, dining].map((r) => outboxOf(r.id)))).flat().length;
    const before = await sent();

    expect(await completeEndedSeatedReservations(branchId)).toBe(2);
    expect(await Promise.all([closed, cleared, dining].map(async (r) => (await statusOf(r.id)).status))).toEqual(["completed", "completed", "seated"]);
    expect(await completeEndedSeatedReservations(branchId)).toBe(0);
    expect(await sent()).toBe(before);
  });
});

describe("seatReservation", () => {
  test("reuses the reservation's block: no second block, the board shows dining, and closing releases that same block", async () => {
    const { branchId, tables } = await setup([2, 4]);
    const r = await book(branchId, "19:00");
    const block = (await blockOf(branchId, r.reservation.id))!;
    const t1 = tables[0]!;

    const reserved = (await getStaffFloor(branchId, at("18:50"))).tables.find((t) => t.id === t1.id)!;
    expect(reserved).toMatchObject({ state: "reserved", reservationId: r.reservation.id, reservation: { guestName: "Alex Tan", partySize: 2 } });

    const res = succeeded(await seatReservation(branchId, r.reservation.id, { now: at("18:50") }));
    expect(res.reservation.status).toBe("seated");
    const [session] = await liveSessions(t1.id);
    expect(session).toMatchObject({ status: "open", blockId: block.id, partySize: 2, tableId: t1.id });
    expect(res.reservation.sessionId).toBe(session!.id);

    const blocks = await allBlocks(branchId, t1.id);
    expect(blocks).toHaveLength(1); // 没有第二条 walk-in 占用
    expect(blocks[0]).toMatchObject({ id: block.id, active: true, source: "reservation" });

    const dining = (await getStaffFloor(branchId, at("18:51"))).tables.find((t) => t.id === t1.id)!;
    expect(dining.state).toBe("dining");
    expect(dining.session).toMatchObject({ id: session!.id, partySize: 2, expectedEndAt: at("20:00").getTime() });
    expect(dining.reservation).toBeNull();
    expect(dining.nextReservationAt).toBeNull(); // 会话自己采用的占用不算「下一个订座」

    // 重复入座（两台平板同时点）原样返回，不会再开一个会话
    expect(succeeded(await seatReservation(branchId, r.reservation.id, { now: at("18:52") })).changed).toBe(false);
    expect(await liveSessions(t1.id)).toHaveLength(1);

    await closeSession(branchId, session!.id, at("19:40"));
    await completeReservationForSession(branchId, session!.id);
    expect((await statusOf(r.reservation.id)).status).toBe("completed");
    expect((await allBlocks(branchId, t1.id))[0]!.active).toBe(false);
    expect((await getStaffFloor(branchId, at("19:41"))).tables.find((t) => t.id === t1.id)!.state).toBe("cleaning");
  });

  test("completion still works after the table was swapped mid-meal, and does nothing for walk-ins", async () => {
    const { branchId, tables } = await setup([2, 2]);
    const r = await book(branchId, "19:00");
    const res = succeeded(await seatReservation(branchId, r.reservation.id, { now: at("19:00") }));
    await moveSession(branchId, res.reservation.sessionId!, tables[1]!.id, at("19:20"));
    await closeSession(branchId, res.reservation.sessionId!, at("19:50"));
    await completeReservationForSession(branchId, res.reservation.sessionId!);
    expect((await statusOf(r.reservation.id)).status).toBe("completed");

    const walkIn = await openTable(branchId, { tableId: tables[0]!.id, durationMinutes: 30 }, at("21:00"));
    await closeSession(branchId, walkIn.id, at("21:10"));
    await completeReservationForSession(branchId, walkIn.id); // 没有对应预订：不报错
    expect((await statusOf(r.reservation.id)).status).toBe("completed");
  });

  test("time rules: opens 60 minutes before, no cut-off for lateness until the dining slot is over", async () => {
    const { branchId } = await setup([2]);
    const r = await book(branchId, "19:00");
    const early = await seatReservation(branchId, r.reservation.id, { now: at("17:59") });
    expect(early).toMatchObject({ ok: false, reason: "too_early", opensAt: at("18:00") });
    expect((await statusOf(r.reservation.id)).status).toBe("confirmed");
    expect(await liveSessions((await blockOf(branchId, r.reservation.id))!.tableId)).toHaveLength(0);

    expect(reasonOf(await seatReservation(branchId, r.reservation.id, { now: at("20:00") }))).toBe("too_late");
    // 迟到 45 分钟：可以入座，占用不顺延，仍到原来的结束时间
    succeeded(await seatReservation(branchId, r.reservation.id, { now: at("19:45") }));
    expect((await blockOf(branchId, r.reservation.id))!.during.end).toEqual(at("20:00"));
  });

  test("a table that still has guests (or is not cleared) rejects the seating and rolls everything back", async () => {
    const { branchId, tables } = await setup([2]);
    const r = await book(branchId, "19:00");
    const walkIn = await openTable(branchId, { tableId: tables[0]!.id, durationMinutes: 30 }, at("18:10"));

    const dining = await seatReservation(branchId, r.reservation.id, { now: at("18:50") });
    expect(dining).toMatchObject({ ok: false, reason: "table_in_use", state: "dining" });
    expect((await statusOf(r.reservation.id)).status).toBe("confirmed");
    expect(await liveSessions(tables[0]!.id)).toHaveLength(1); // 只有那个散客会话

    await closeSession(branchId, walkIn.id, at("18:50"));
    expect(await seatReservation(branchId, r.reservation.id, { now: at("18:51") })).toMatchObject({ ok: false, reason: "table_in_use", state: "cleaning" });
    await clearSession(branchId, walkIn.id, at("18:52"));
    succeeded(await seatReservation(branchId, r.reservation.id, { now: at("18:53") }));
  });

  test("seating early is refused while an earlier booking still holds the table", async () => {
    const { branchId } = await setup([2]);
    const first = await book(branchId, "18:00");
    const second = await book(branchId, "19:00");
    expect(reasonOf(await seatReservation(branchId, second.reservation.id, { now: at("18:30") }))).toBe("table_taken");
    expect((await statusOf(second.reservation.id)).status).toBe("confirmed");
    await markNoShow(branchId, first.reservation.id, { now: at("18:31") });
    succeeded(await seatReservation(branchId, second.reservation.id, { now: at("18:32") }));
  });

  test("openTable only adopts an active reservation block on that very table", async () => {
    const { branchId, tables } = await setup([2, 2]);
    const r = await book(branchId, "19:00");
    const block = (await blockOf(branchId, r.reservation.id))!;
    const now = at("18:50");
    await expect(openTable(branchId, { tableId: tables[1]!.id, blockId: block.id }, now)).rejects.toBeInstanceOf(BlockNotUsableError); // 另一张桌
    await expect(openTable(branchId, { tableId: tables[0]!.id, blockId: block.id + 999_999 }, now)).rejects.toBeInstanceOf(BlockNotUsableError);
    const walkIn = await openTable(branchId, { tableId: tables[1]!.id, durationMinutes: 30 }, now);
    const walkInBlock = (await allBlocks(branchId, tables[1]!.id)).find((b) => b.source === "walk_in")!;
    await closeSession(branchId, walkIn.id, at("18:55"));
    await expect(openTable(branchId, { tableId: tables[1]!.id, blockId: walkInBlock.id }, at("18:56"))).rejects.toBeInstanceOf(BlockNotUsableError); // 不是预订占用 / 已释放
    await cancelReservation(branchId, r.reservation.id, { now });
    await expect(openTable(branchId, { tableId: tables[0]!.id, blockId: block.id }, now)).rejects.toBeInstanceOf(BlockNotUsableError); // 已释放
    expect(await liveSessions(tables[0]!.id)).toHaveLength(0);
  });

  test("a walk-in is still refused on a reserved table, as before", async () => {
    const { branchId, tables } = await setup([2]);
    await book(branchId, "19:00");
    await expect(openTable(branchId, { tableId: tables[0]!.id, durationMinutes: 90 }, at("18:50"))).rejects.toBeInstanceOf(TableBookedError);
    // 老的散客开台路径不变：空档里开台正常，且新建的是 walk-in 占用
    const s = await openTable(branchId, { tableId: tables[0]!.id, durationMinutes: 15 }, at("18:40"));
    expect((await allBlocks(branchId, tables[0]!.id)).find((b) => b.id === s.blockId)).toMatchObject({ source: "walk_in", refId: s.id });
  });
});

describe("concurrency", () => {
  test("two staff changing the same booking at once: both serialize, one active block always matches the final time", async () => {
    const { branchId } = await setup([2, 2]);
    const r = await book(branchId, "19:00");
    const [a, b] = await Promise.all([
      changeReservationTime(branchId, r.reservation.id, at("20:00"), { now: NOW }),
      changeReservationTime(branchId, r.reservation.id, at("20:30"), { now: NOW }),
    ]);
    expect([a.ok, b.ok]).toEqual([true, true]);
    const row = await statusOf(r.reservation.id);
    expect([at("20:00").getTime(), at("20:30").getTime()]).toContain(row.startAt.getTime());
    const live = (await Promise.all((await db.select().from(diningTables).where(eq(diningTables.branchId, branchId))).map((t) => allBlocks(branchId, t.id)))).flat().filter((x) => x.active);
    expect(live).toHaveLength(1);
    expect(live[0]!.during.start).toEqual(row.startAt);
    expect((await outboxOf(r.reservation.id)).filter((m) => m.template === "reservation_rescheduled")).toHaveLength(2);
  });

  test("two staff cancelling and seating the same booking: exactly one wins and the rest is consistent", async () => {
    for (let i = 0; i < 4; i++) {
      const { branchId, tables } = await setup([2]);
      const r = await book(branchId, "19:00");
      const [cancel, seat] = await Promise.all([
        cancelReservation(branchId, r.reservation.id, { now: at("18:55") }),
        seatReservation(branchId, r.reservation.id, { now: at("18:55") }),
      ]);
      expect(Number(cancel.ok) + Number(seat.ok)).toBe(1);
      const row = await statusOf(r.reservation.id);
      const sessions = await liveSessions(tables[0]!.id);
      if (seat.ok) {
        expect(row.status).toBe("seated");
        expect(sessions).toHaveLength(1);
        expect((await blockOf(branchId, r.reservation.id))!.id).toBe(sessions[0]!.blockId);
      } else {
        expect(row.status).toBe("cancelled");
        expect(sessions).toHaveLength(0);
        expect(await blockOf(branchId, r.reservation.id)).toBeNull();
      }
    }
  });

  test("changing a time races a guest booking for the same slot: exactly one gets it", async () => {
    for (let i = 0; i < 6; i++) {
      const { branchId, tables } = await setup([2]);
      const mine = await book(branchId, "19:00");
      const [staff, guest] = await Promise.all([
        changeReservationTime(branchId, mine.reservation.id, at("20:30"), { now: NOW }),
        createReservation({ branchId, startAt: at("20:30"), partySize: 2, guestName: "Racer", phone: nextPhone(), locale: "en", idempotencyKey: nextKey() }, { now: NOW }),
      ]);
      expect(Number(staff.ok) + Number(guest.ok)).toBe(1); // 恰好一个拿到 20:30
      const active = (await allBlocks(branchId, tables[0]!.id)).filter((b) => b.active);
      const at2030 = active.filter((b) => b.during.start.getTime() === at("20:30").getTime());
      expect(at2030).toHaveLength(1);
      if (staff.ok) {
        expect(guest).toMatchObject({ ok: false, reason: "slot_taken" });
        expect(active).toHaveLength(1); // 旧的 19:00 放掉了
        expect((await statusOf(mine.reservation.id)).startAt).toEqual(at("20:30"));
      } else {
        expect(staff).toMatchObject({ ok: false, reason: "slot_taken" });
        expect(active).toHaveLength(2); // 自己原来的 19:00 还在，客人拿了 20:30
        expect((await statusOf(mine.reservation.id)).startAt).toEqual(at("19:00"));
        expect((await blockOf(branchId, mine.reservation.id))!.during.start).toEqual(at("19:00"));
      }
    }
  });

  test("two bookings moved to the same free table at once: exactly one gets it, the other stays put", async () => {
    const { branchId, tables } = await setup([2, 2, 2]);
    const a = await book(branchId, "19:00"); // T1
    const b = await book(branchId, "19:00"); // T2
    const [x, y] = await Promise.all([changeReservationTable(branchId, a.reservation.id, tables[2]!.id), changeReservationTable(branchId, b.reservation.id, tables[2]!.id)]);
    expect(Number(x.ok) + Number(y.ok)).toBe(1);
    expect(reasonOf(x.ok ? y : x)).toBe("table_taken");
    const loser = x.ok ? b : a;
    expect((await blockOf(branchId, loser.reservation.id))!.tableId).toBe(loser.tableId);
    const live = (await Promise.all(tables.map((t) => allBlocks(branchId, t.id)))).flat().filter((blk) => blk.active);
    expect(live).toHaveLength(2);
    expect(new Set(live.map((blk) => blk.tableId)).size).toBe(2);
  });
});

describe("moving a seated booking to another table", () => {
  test("the block keeps its reservation source, so the list shows the current table and the board never calls it reserved", async () => {
    const { branchId, tables } = await setup([2, 4]);
    const r = await book(branchId, "19:00");
    const id = r.reservation.id;
    succeeded(await seatReservation(branchId, id, { now: at("19:00") }));
    const [session] = await liveSessions(tables[0]!.id);
    await moveSession(branchId, session!.id, tables[1]!.id, at("19:05"));
    expect((await listReservationsOnDate(branchId, DAY))[0]!.table?.code).toBe("T2");
    expect(await blockOf(branchId, id)).toMatchObject({ tableId: tables[1]!.id });
    const floor = async () => (await getStaffFloor(branchId, at("19:06"))).tables.map((t) => [t.code, t.state, t.nextReservationAt]);
    expect(await floor()).toEqual([["T1", "free", null], ["T2", "dining", null]]);
    await closeSession(branchId, session!.id, at("19:10"));
    expect(await floor()).toEqual([["T1", "free", null], ["T2", "cleaning", null]]);
    expect((await listReservationsOnDate(branchId, DAY))[0]!.table?.code).toBe("T2");
  });
});

describe("updateTableGuarded (D45: shrinking a table below a booked party)", () => {
  type Table = Awaited<ReturnType<typeof createTable>>;
  const resize = (branchId: number, t: Table, capacityMax: number, now = NOW) => updateTableGuarded(branchId, t.id, { areaId: t.areaId, code: t.code, capacityMax }, now);
  const capacityOf = async (branchId: number, t: Table) => (await getTable(branchId, t.id))!.capacityMax;

  test("an unfinished booking larger than the new max blocks the save; nothing changes", async () => {
    const { branchId, tables } = await setup([6]);
    const first = await book(branchId, "18:00", { partySize: 5 });
    await book(branchId, "20:00", { partySize: 6 });
    const error = await resize(branchId, tables[0]!, 4).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TableTooSmallError);
    expect(error).toMatchObject({ count: 2, earliestAt: at("18:00") });
    expect(await capacityOf(branchId, tables[0]!)).toBe(6);
    // 只超过一部分：只数超过的那个。
    expect(await resize(branchId, tables[0]!, 5).catch((e: unknown) => e)).toMatchObject({ count: 1, earliestAt: at("20:00") });
    // 时段过了、没标未到店的不算。
    await expect(resize(branchId, tables[0]!, 5, at("21:30"))).resolves.toMatchObject({ capacityMax: 5 });
    // 变大、不变（只改桌号）不查。
    await expect(resize(branchId, tables[0]!, 8)).resolves.toMatchObject({ capacityMax: 8 });
    await cancelReservation(branchId, first.reservation.id, { now: NOW });
  });

  test("cancelled bookings and small parties don't count", async () => {
    const { branchId, tables } = await setup([6]);
    const big = await book(branchId, "18:00", { partySize: 6 });
    await book(branchId, "20:00", { partySize: 2 });
    await cancelReservation(branchId, big.reservation.id, { now: NOW });
    await expect(resize(branchId, tables[0]!, 2)).resolves.toMatchObject({ capacityMax: 2 });
  });

  test("a seated party counts on the table it sits at now, even past its end time", async () => {
    const { branchId, tables } = await setup([6, 8]);
    const r = await book(branchId, "19:00", { partySize: 6 });
    succeeded(await seatReservation(branchId, r.reservation.id, { now: at("19:00") }));
    const [session] = await liveSessions(tables[0]!.id);
    await moveSession(branchId, session!.id, tables[1]!.id, at("19:05"));
    await expect(resize(branchId, tables[1]!, 4, at("23:00"))).rejects.toBeInstanceOf(TableTooSmallError);
    await expect(resize(branchId, tables[0]!, 2, at("19:06"))).resolves.toMatchObject({ capacityMax: 2 });
    await closeSession(branchId, session!.id, at("20:00"));
    await completeReservationForSession(branchId, session!.id);
    await expect(resize(branchId, tables[1]!, 4, at("20:01"))).resolves.toMatchObject({ capacityMax: 4 });
  });
});

describe("TableInUseError stays what qr-ordering says it is", () => {
  test("walk-in open on a table with a live session still throws TableInUseError", async () => {
    const { branchId, tables } = await setup([2]);
    await openTable(branchId, { tableId: tables[0]!.id, durationMinutes: 30 }, at("18:00"));
    await expect(openTable(branchId, { tableId: tables[0]!.id, durationMinutes: 30 }, at("18:01"))).rejects.toBeInstanceOf(TableInUseError);
  });
});

// 平板 A 打开编辑面板后，同事在平板 B 改过同一条预订；A 再保存时只该写自己改过的字段。
describe("旧平板上改订座资料", () => {
  test("只改姓名：同事刚改的人数和过敏备注不被盖掉", async () => {
    const { branchId } = await setup([2, 4]);
    const { reservation } = await book(branchId, "19:00");
    const opened = { partySize: 2, guestName: "Alex Tan", phone: reservation.phone, note: "" };
    succeeded(await updateReservationDetails(branchId, reservation.id, { ...opened, partySize: 4, note: "peanut allergy", opened }));
    const saved = succeeded(await updateReservationDetails(branchId, reservation.id, { ...opened, guestName: "Alex Tan Jr", opened }));
    expect(saved.reservation).toMatchObject({ guestName: "Alex Tan Jr", partySize: 4, note: "peanut allergy" });
  });

  test("两边改了同一个字段：以后保存的为准", async () => {
    const { branchId } = await setup([2, 4]);
    const { reservation } = await book(branchId, "19:00");
    const opened = { partySize: 2, guestName: "Alex Tan", phone: reservation.phone, note: "" };
    succeeded(await updateReservationDetails(branchId, reservation.id, { ...opened, note: "window", opened }));
    const saved = succeeded(await updateReservationDetails(branchId, reservation.id, { ...opened, note: "booth", opened }));
    expect(saved.reservation.note).toBe("booth");
  });

  test("只改姓名、同事期间改了电话：等的是现在这个号码的手机号锁", async () => {
    const { branchId } = await setup([2]);
    const { reservation } = await book(branchId, "19:00");
    const opened = { partySize: 2, guestName: "Alex Tan", phone: reservation.phone, note: "" };
    const phone = nextPhone();
    succeeded(await updateReservationDetails(branchId, reservation.id, { ...opened, phone, opened }));

    // 「匿名化」正握着新号码的锁。
    const other = await pool.connect();
    try {
      await other.query("begin");
      await other.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`reservation-phone:${phone}`]);
      let settled = false;
      const edit = updateReservationDetails(branchId, reservation.id, { ...opened, guestName: "Alex Tan Jr", opened }).finally(() => (settled = true));
      await new Promise((r) => setTimeout(r, 200));
      expect(settled).toBe(false);
      await other.query("rollback");
      expect(succeeded(await edit).reservation).toMatchObject({ guestName: "Alex Tan Jr", phone });
    } finally {
      other.release(true);
    }
  });
});

describe("early seatReservation lock order", () => {
  test("提前入座等桌台行锁，锁后看到空档里刚订上的占用", async () => {
    // 另一个事务握着桌台行锁写入 [18:00, 19:00) 占用，提前入座必须等锁并在锁后看到冲突返回 table_taken。
    const b2 = await setup([2]);
    const r2 = await book(b2.branchId, "19:00");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const holding = new Promise<void>((resolve) => (locked = resolve));
    const holder = db.transaction(async (tx) => {
      await tx.select({ id: diningTables.id }).from(diningTables).where(eq(diningTables.id, b2.tables[0]!.id)).for("no key update");
      locked();
      await gate;
      await tx.insert(tableBlocks).values({ tableId: b2.tables[0]!.id, during: { start: at("18:00"), end: at("19:00") }, source: "reservation", refId: 999_999 });
    });
    await holding;
    let settled = false;
    const seating = seatReservation(b2.branchId, r2.reservation.id, { now: at("18:15") }).then((res) => {
      settled = true;
      return res;
    });
    await new Promise((r) => setTimeout(r, 150));
    expect(settled).toBe(false); // 在等桌台行锁
    release();
    await holder;
    expect(reasonOf(await seating)).toBe("table_taken");
    expect(await liveSessions(b2.tables[0]!.id)).toHaveLength(0);
  });
});

describe("提前入座：占用从入座那一刻算起", () => {
  const tryBook = (branchId: number, startAt: Date) =>
    createReservation({ branchId, startAt, partySize: 2, guestName: "Late Booker", phone: nextPhone(), locale: "en", idempotencyKey: nextKey() }, { now: NOW });
  const during = async (branchId: number, id: number) => (await blockOf(branchId, id))!.during;
  const sleep = () => new Promise((r) => setTimeout(r, 200));

  test("原定时间之前的空档订不进这张桌了；不重叠的更早时段照常能订", async () => {
    const { branchId } = await setup([2]);
    const r = await book(branchId, "20:00");
    succeeded(await seatReservation(branchId, r.reservation.id, { now: at("19:15") }));
    expect(await during(branchId, r.reservation.id)).toEqual({ start: at("19:15"), end: at("21:00") });
    expect((await tryBook(branchId, at("18:30"))).ok).toBe(false); // [18:30, 19:30) 碰到 19:15 起的占用
    expect((await tryBook(branchId, at("18:00"))).ok).toBe(true);
  });

  test.each(["seat", "book"] as const)("入座和订座同时抢空档，%s 先排上队：恰好一边成", async (first) => {
    const { branchId, tables } = await setup([2]);
    const r = await book(branchId, "19:00");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const holding = new Promise<void>((resolve) => (locked = resolve));
    const holder = db.transaction(async (tx) => {
      await tx.select({ id: diningTables.id }).from(diningTables).where(eq(diningTables.id, tables[0]!.id)).for("no key update");
      locked();
      await gate;
    });
    await holding;
    const seat = () => seatReservation(branchId, r.reservation.id, { now: at("18:15") });
    const grab = () => tryBook(branchId, at("18:00"));
    const winner = (first === "seat" ? seat : grab)();
    await sleep();
    const loser = (first === "seat" ? grab : seat)();
    await sleep();
    release();
    await holder;
    expect([(await winner).ok, (await loser).ok]).toEqual([true, false]);
  });

  test("改桌：先改桌再提前入座，空档跟着新桌走；入座后再换桌，离开的桌放出来", async () => {
    const { branchId, tables } = await setup([2, 2, 2]);
    const r = await book(branchId, "19:00");
    const id = r.reservation.id;
    succeeded(await changeReservationTable(branchId, id, tables[1]!.id));
    succeeded(await seatReservation(branchId, id, { now: at("18:15") }));
    expect(await blockOf(branchId, id)).toMatchObject({ tableId: tables[1]!.id, during: { start: at("18:15"), end: at("20:00") } });

    const [session] = await liveSessions(tables[1]!.id);
    await moveSession(branchId, session!.id, tables[2]!.id, at("18:20"));
    expect(await blockOf(branchId, id)).toMatchObject({ tableId: tables[2]!.id, during: { start: at("18:20"), end: at("20:00") } });
    // T1、T2 空着，T3 从 18:20 占着：18:30 正好能订两单。
    expect([(await tryBook(branchId, at("18:30"))).ok, (await tryBook(branchId, at("18:30"))).ok, (await tryBook(branchId, at("18:30"))).ok]).toEqual([true, true, false]);
  });

  test("撤销：入座没成整笔回滚，占用还是原定时段；入座后关台，空档和原时段都放出来", async () => {
    const { branchId, tables } = await setup([2]);
    const r = await book(branchId, "19:00");
    const id = r.reservation.id;
    const walkIn = await openTable(branchId, { tableId: tables[0]!.id, durationMinutes: 30 }, at("17:00")); // 超时还没走
    expect(reasonOf(await seatReservation(branchId, id, { now: at("18:15") }))).toBe("table_in_use");
    expect(await during(branchId, id)).toEqual({ start: at("19:00"), end: at("20:00") });

    await closeSession(branchId, walkIn.id, at("18:16"));
    await clearSession(branchId, walkIn.id, at("18:17"));
    const seated = succeeded(await seatReservation(branchId, id, { now: at("18:20") }));
    await closeSession(branchId, seated.reservation.sessionId!, at("18:25"));
    expect((await tryBook(branchId, at("18:30"))).ok).toBe(true);
  });

  test("跨午夜：零点的订座 23:15 提前入座，占用从前一天 23:15 起", async () => {
    const { branchId } = await setup([2], {}, { weekday: 5, opensAt: "18:00", closesAt: "02:00" });
    const r = await book(branchId, "00:00", { startAt: at("00:00", "2026-12-19") });
    succeeded(await seatReservation(branchId, r.reservation.id, { now: at("23:15") }));
    expect(await during(branchId, r.reservation.id)).toEqual({ start: at("23:15"), end: at("01:00", "2026-12-19") });
    expect((await tryBook(branchId, at("23:00"))).ok).toBe(false);
    expect((await tryBook(branchId, at("22:00"))).ok).toBe(true);
    expect((await listReservationsOnDate(branchId, DAY)).find((x) => x.id === r.reservation.id)?.table?.code).toBe("T1");
  });
});

