import { eq, inArray } from "drizzle-orm";
import { afterAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { createArea, createTable, listBlocks } from "@/modules/branch-tables";
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createBranch, replaceWeeklyHours, setBranchActive } from "@/modules/branches";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { notificationOutbox } from "@/modules/notifications/schema"; // eslint-disable-line no-restricted-imports -- 测试清理与断言
import { tableSessions } from "@/modules/qr-ordering/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createReservation } from "./create";
import { cancelByGuest, changeTimeByGuest, getGuestChangeSlots } from "./guest";
import { markNoShow, seatReservation } from "./manage";
import { getReservationStatsByPhones } from "./member-history";
import { getReservationByPublicCode } from "./public";
import { DEFAULT_BOOKING_RULES } from "./rules";
import { reservations } from "./schema";
import { updateBookingRules } from "./service";

const suffix = Math.random().toString(36).slice(2, 8);
const branchIds: number[] = [];
const phones: string[] = [];

afterAll(async () => {
  if (phones.length) await db.delete(notificationOutbox).where(inArray(notificationOutbox.recipient, phones));
  if (branchIds.length) {
    await db.update(reservations).set({ sessionId: null }).where(inArray(reservations.branchId, branchIds));
    await db.delete(tableSessions).where(inArray(tableSessions.branchId, branchIds));
    const tables = await db.select({ id: diningTables.id }).from(diningTables).where(inArray(diningTables.branchId, branchIds));
    if (tables.length) await db.delete(tableBlocks).where(inArray(tableBlocks.tableId, tables.map((t) => t.id)));
    for (const id of branchIds) await db.delete(branches).where(eq(branches.id, id));
  }
  await pool.end();
});

const NOW = new Date("2026-12-14T12:00:00+08:00"); // 周一；2026-12-18 是周五
const at = (time: string, date = "2026-12-18") => new Date(`${date}T${time}:00+08:00`);

const base = 70_000_000 + Math.floor(Math.random() * 9_000_000);
let counter = 0;
const nextPhone = () => {
  const phone = `+65${base + ++counter * 11}`;
  phones.push(phone);
  return phone;
};

async function setup(capacities: number[] = [2, 4], rules: Partial<typeof DEFAULT_BOOKING_RULES> = {}) {
  const branch = await createBranch({ slug: `gst-${suffix}-${branchIds.length}`, name: { en: "Guest test", zh: "自助测试" } });
  branchIds.push(branch.id);
  await replaceWeeklyHours(branch.id, [{ weekday: 5, opensAt: "18:00", closesAt: "22:00" }]);
  await updateBookingRules(branch.id, { ...DEFAULT_BOOKING_RULES, turnoverMinutes: 0, durationMinutes: 60, minLeadMinutes: 0, ...rules });
  const area = await createArea(branch.id, { name: { en: "Hall" } });
  for (const [i, capacityMax] of capacities.entries()) await createTable(branch.id, { areaId: area.id, code: `T${i + 1}`, capacityMax });
  return branch.id;
}

const request = (branchId: number, startAt: Date, phone = nextPhone()) => ({
  branchId,
  startAt,
  partySize: 2,
  guestName: "Alex Tan",
  phone,
  locale: "en",
  idempotencyKey: `g-${suffix}-${++counter}`,
});

async function book(branchId: number, startAt: Date, phone?: string) {
  const r = await createReservation(request(branchId, startAt, phone), { now: NOW });
  if (!r.ok) throw new Error(`expected ok, got ${r.reason}`);
  return r.reservation;
}

const row = async (id: number) => (await db.select().from(reservations).where(eq(reservations.id, id)))[0]!;
const activeBlocks = (branchId: number) => listBlocks(branchId, { start: at("00:00"), end: at("00:00", "2027-01-30") });
const holdsOf = async (branchId: number, id: number) => (await activeBlocks(branchId)).filter((b) => b.source === "reservation" && b.refId === id).map((b) => b.during.start.getTime());
const sent = async (phone: string) => (await db.select().from(notificationOutbox).where(eq(notificationOutbox.recipient, phone))).map((n) => n.template).sort();
const now = { now: NOW };

describe("changeTimeByGuest", () => {
  test("moves the booking and its table, counts the change and queues the new time", async () => {
    const branchId = await setup([2]);
    const r = await book(branchId, at("19:00"));
    // 新时段和自己原来的重叠：自己占的桌不能挡住自己
    expect((await getGuestChangeSlots(r.publicCode, "2026-12-18", NOW)).slots).toContainEqual(at("19:30"));
    expect((await getGuestChangeSlots(r.publicCode, "2026-12-18", NOW)).slots).not.toContainEqual(at("19:00"));
    expect(await changeTimeByGuest(r.publicCode, at("19:30"), now)).toEqual({ ok: true, changed: true });
    const after = await row(r.id);
    expect([after.startAt, after.endAt, after.guestChanges, after.status]).toEqual([at("19:30"), at("20:30"), 1, "confirmed"]);
    expect(await holdsOf(branchId, r.id)).toEqual([at("19:30").getTime()]);
    expect((await getReservationByPublicCode(r.publicCode))?.changesLeft).toBe(2);
    expect(await sent(r.phone)).toEqual(["reservation_confirmed", "reservation_rescheduled"]);
    // 重复点击：没有改动，不占次数
    expect(await changeTimeByGuest(r.publicCode, at("19:30"), now)).toEqual({ ok: true, changed: false });
    expect((await row(r.id)).guestChanges).toBe(1);
  });

  test("a retry after the new time has arrived still says it is done; other times are refused as started", async () => {
    const branchId = await setup([2]);
    const r = await book(branchId, at("19:00"));
    expect(await changeTimeByGuest(r.publicCode, at("19:30"), now)).toEqual({ ok: true, changed: true });
    const later = { now: at("19:31") };
    expect(await changeTimeByGuest(r.publicCode, at("19:30"), later)).toEqual({ ok: true, changed: false });
    expect(await changeTimeByGuest(r.publicCode, at("20:00"), later)).toEqual({ ok: false, reason: "started" });
  });

  test("stops after three changes; cancelling is still possible", async () => {
    const branchId = await setup([2]);
    const r = await book(branchId, at("18:00"));
    for (const t of ["19:00", "18:00", "19:00"]) expect(await changeTimeByGuest(r.publicCode, at(t), now)).toMatchObject({ ok: true });
    expect(await changeTimeByGuest(r.publicCode, at("20:00"), now)).toEqual({ ok: false, reason: "change_limit" });
    expect((await getGuestChangeSlots(r.publicCode, "2026-12-18", NOW)).slots).toEqual([]);
    expect((await row(r.id)).startAt).toEqual(at("19:00"));
    // 来回改到同一个时间，每次都要通知
    expect((await sent(r.phone)).filter((x) => x === "reservation_rescheduled")).toHaveLength(3);
    expect(await cancelByGuest(r.publicCode, now)).toEqual({ ok: true, changed: true });
  });

  test("follows the same rules as a new booking: lead time, booking window, opening hours and slot grid", async () => {
    const branchId = await setup([2], { minLeadMinutes: 120, maxDaysAhead: 7 });
    const r = await book(branchId, at("21:00"));
    const friday = { now: at("17:30") };
    for (const bad of [at("19:00"), at("20:10"), at("22:00"), at("19:00", "2026-12-25")])
      expect(await changeTimeByGuest(r.publicCode, bad, bad > at("23:00") ? now : friday)).toEqual({ ok: false, reason: "slot_unavailable" });
    expect((await row(r.id)).startAt).toEqual(at("21:00"));
    expect(await changeTimeByGuest(r.publicCode, at("19:30"), friday)).toMatchObject({ ok: true });
  });

  test("改时间沿用预订原来的用餐时长：之后改了订座规则，可选时段、结束时间和占桌都不变", async () => {
    const branchId = await setup([2], { durationMinutes: 90 });
    const r = await book(branchId, at("18:00"));
    await updateBookingRules(branchId, { ...DEFAULT_BOOKING_RULES, turnoverMinutes: 0, durationMinutes: 60, minLeadMinutes: 0 });
    // 90 分钟要在 22:00 前吃完，最晚 20:30 开始
    expect((await getGuestChangeSlots(r.publicCode, "2026-12-18", NOW)).slots.at(-1)).toEqual(at("20:30"));
    expect(await changeTimeByGuest(r.publicCode, at("21:00"), now)).toEqual({ ok: false, reason: "slot_unavailable" });
    expect(await changeTimeByGuest(r.publicCode, at("19:00"), now)).toEqual({ ok: true, changed: true });
    expect((await row(r.id)).endAt).toEqual(at("20:30"));
    expect((await activeBlocks(branchId)).find((b) => b.refId === r.id)?.during.end).toEqual(at("20:30"));
  });

  test("a taken time leaves the old booking exactly as it was and offers nearby times", async () => {
    const branchId = await setup([2]);
    const mine = await book(branchId, at("18:00"));
    await book(branchId, at("20:00"));
    const result = await changeTimeByGuest(mine.publicCode, at("20:00"), now);
    expect(result).toMatchObject({ ok: false, reason: "slot_taken" });
    if (result.ok || result.reason !== "slot_taken") throw new Error("unreachable");
    expect(result.alternatives).toContainEqual(at("19:00"));
    expect(result.alternatives).not.toContainEqual(at("18:00"));
    const after = await row(mine.id);
    expect([after.startAt, after.guestChanges]).toEqual([at("18:00"), 0]);
    expect(await holdsOf(branchId, mine.id)).toEqual([at("18:00").getTime()]);
  });

  test("moving to another day respects the per-phone daily limit", async () => {
    const branchId = await setup([2, 2, 2]);
    const phone = nextPhone();
    await book(branchId, at("18:00", "2026-12-25"), phone);
    await book(branchId, at("20:00", "2026-12-25"), phone);
    const other = await book(branchId, at("18:00"), phone);
    expect(await changeTimeByGuest(other.publicCode, at("19:00", "2026-12-25"), now)).toEqual({ ok: false, reason: "phone_limit" });
    expect((await row(other.id)).startAt).toEqual(at("18:00"));
  });

  test("an inactive branch cannot be rescheduled but can still be cancelled; unknown codes are not found", async () => {
    const branchId = await setup([2]);
    const r = await book(branchId, at("19:00"));
    await setBranchActive(branchId, false);
    expect(await changeTimeByGuest(r.publicCode, at("20:00"), now)).toEqual({ ok: false, reason: "slot_unavailable" });
    expect(await cancelByGuest(r.publicCode, now)).toMatchObject({ ok: true });
    for (const code of ["0".repeat(24), "nope"]) {
      expect(await cancelByGuest(code, now)).toEqual({ ok: false, reason: "not_found" });
      expect(await changeTimeByGuest(code, at("19:00"), now)).toEqual({ ok: false, reason: "not_found" });
    }
  });
});

describe("getGuestChangeSlots: other days", () => {
  test("a day held only by this booking is offered; a day whose only slot is the current time is not", async () => {
    const branchId = await setup([2]);
    await replaceWeeklyHours(branchId, [{ weekday: 5, opensAt: "18:00", closesAt: "19:00" }]); // 每周只有周五 18:00 这一格
    const mine = await book(branchId, at("18:00", "2026-12-25"));
    await book(branchId, at("18:00"));
    const nextDates = async () => (await getGuestChangeSlots(mine.publicCode, "2026-12-18", NOW)).nextDates;
    expect(await nextDates()).not.toContain("2026-12-25");
    await replaceWeeklyHours(branchId, [{ weekday: 5, opensAt: "18:00", closesAt: "19:30" }]); // 多出 18:30，和自己的占用重叠
    expect(await nextDates()).toContain("2026-12-25");
  });
});

describe("cancelByGuest", () => {
  test("releases the table, queues the message, and member stats count one cancellation and nothing upcoming", async () => {
    const branchId = await setup([2]);
    const r = await book(branchId, at("19:00"));
    expect(await cancelByGuest(r.publicCode, now)).toEqual({ ok: true, changed: true });
    expect((await row(r.id)).status).toBe("cancelled");
    expect(await holdsOf(branchId, r.id)).toEqual([]);
    expect(await sent(r.phone)).toEqual(["reservation_cancelled", "reservation_confirmed"]);
    expect((await getReservationStatsByPhones([r.phone], NOW)).get(r.phone)).toMatchObject({ bookings: 1, cancelled: 1, upcoming: 0, arrivals: 0, noShows: 0 });
    await book(branchId, at("19:00")); // 时段可以再订
  });

  test("two cancels at once cancel once and send one message", async () => {
    const branchId = await setup([2]);
    const r = await book(branchId, at("19:00"));
    const results = await Promise.all([cancelByGuest(r.publicCode, now), cancelByGuest(r.publicCode, now)]);
    expect(results.map((x) => x.ok && x.changed).sort()).toEqual([false, true]);
    expect((await sent(r.phone)).filter((x) => x === "reservation_cancelled")).toHaveLength(1);
  });
});

describe("only confirmed bookings before their start time", () => {
  test("at or after the start time nothing can be changed", async () => {
    const branchId = await setup([2]);
    const r = await book(branchId, at("19:00"));
    for (const time of ["19:00", "19:40"]) {
      expect(await cancelByGuest(r.publicCode, { now: at(time) })).toEqual({ ok: false, reason: "started" });
      expect(await changeTimeByGuest(r.publicCode, at("20:30"), { now: at(time) })).toEqual({ ok: false, reason: "started" });
    }
    expect((await row(r.id)).status).toBe("confirmed");
  });

  test("seated and no-show bookings are refused", async () => {
    const branchId = await setup([2, 2]);
    const seated = await book(branchId, at("19:00"));
    const missed = await book(branchId, at("19:00"));
    expect(await seatReservation(branchId, seated.id, { now: at("18:30") })).toMatchObject({ ok: true });
    expect(await markNoShow(branchId, missed.id, { now: at("19:30") })).toMatchObject({ ok: true });
    for (const r of [seated, missed]) {
      expect(await cancelByGuest(r.publicCode, now)).toEqual({ ok: false, reason: "not_confirmed" });
      expect(await changeTimeByGuest(r.publicCode, at("20:00"), now)).toEqual({ ok: false, reason: "not_confirmed" });
    }
  });
});

describe("concurrency", () => {
  test("a reschedule and a new booking racing for the last table: exactly one gets it", async () => {
    for (let i = 0; i < 6; i++) {
      const branchId = await setup([2]);
      const mine = await book(branchId, at("18:00"));
      const rival = request(branchId, at("20:00"));
      const [change, create] = await Promise.all([changeTimeByGuest(mine.publicCode, at("20:00"), now), createReservation(rival, now)]);
      expect([change.ok, create.ok].filter(Boolean)).toHaveLength(1);
      expect(await holdsOf(branchId, mine.id)).toEqual([at(change.ok ? "20:00" : "18:00").getTime()]);
      expect((await row(mine.id)).startAt).toEqual(at(change.ok ? "20:00" : "18:00"));
      const held = (await activeBlocks(branchId)).filter((b) => b.during.start.getTime() === at("20:00").getTime());
      expect(held).toHaveLength(1);
    }
  });

  test("two reschedules at once with one change left: only one goes through", async () => {
    const branchId = await setup([2]);
    const r = await book(branchId, at("18:00"));
    await db.update(reservations).set({ guestChanges: 2 }).where(eq(reservations.id, r.id));
    const results = await Promise.all([changeTimeByGuest(r.publicCode, at("19:00"), now), changeTimeByGuest(r.publicCode, at("20:00"), now)]);
    expect(results.filter((x) => x.ok)).toHaveLength(1);
    expect(results.find((x) => !x.ok)).toEqual({ ok: false, reason: "change_limit" });
    expect((await row(r.id)).guestChanges).toBe(3);
    expect(await holdsOf(branchId, r.id)).toHaveLength(1);
  });
});

describe("品牌隔离", () => {
  test("别家品牌的预订：凭公开编号查不到，也改不了、取消不了", async () => {
    const branchId = await setup([2]);
    const r = await book(branchId, at("19:00"));
    await db.update(reservations).set({ brandId: 2 }).where(eq(reservations.id, r.id));
    expect(await getReservationByPublicCode(r.publicCode)).toBeNull();
    expect(await getGuestChangeSlots(r.publicCode, "2026-12-18", NOW)).toEqual({ slots: [], nextDates: [] });
    expect(await changeTimeByGuest(r.publicCode, at("19:30"), now)).toEqual({ ok: false, reason: "not_found" });
    expect(await cancelByGuest(r.publicCode, now)).toEqual({ ok: false, reason: "not_found" });
    expect(await row(r.id)).toMatchObject({ status: "confirmed", startAt: at("19:00") });
  });
});
