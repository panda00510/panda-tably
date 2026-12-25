import { eq, inArray, like, or } from "drizzle-orm";
import { afterAll, describe, expect, test, vi } from "vitest";
import { ANONYMISED_NAME } from "@/lib/anonymised";
import { db, pool } from "@/lib/db";
import { createArea, createTable, listBlocks, setTableActive, updateTable } from "@/modules/branch-tables";
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createBranch, replaceWeeklyHours } from "@/modules/branches";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { notificationOutbox } from "@/modules/notifications/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { openTable } from "@/modules/qr-ordering";
import { tableSessions } from "@/modules/qr-ordering/schema"; // eslint-disable-line no-restricted-imports -- 测试直接查会话、清理数据
import { createReservationByStaff } from "./create";
import { listReservationsOnDate, seatReservation } from "./manage";
import { DEFAULT_BOOKING_RULES } from "./rules";
import { reservations, waitlistEntries } from "./schema";
import * as businessDay from "./business-day";
import { updateBookingRules } from "./service";
import { getTimeline } from "./timeline";
import { addToWaitlist, getWaitlist, leaveWaitlist, purgeWaitlists, seatFromWaitlist } from "./waitlist";

const suffix = Math.random().toString(36).slice(2, 8);
const branchIds: number[] = [];

afterAll(async () => {
  if (branchIds.length) {
    const resv = await db.select({ id: reservations.id }).from(reservations).where(inArray(reservations.branchId, branchIds));
    if (resv.length) await db.delete(notificationOutbox).where(or(...resv.map((r) => like(notificationOutbox.dedupeKey, `reservation:${r.id}:%`))));
    await db.delete(reservations).where(inArray(reservations.branchId, branchIds));
    await db.delete(tableSessions).where(inArray(tableSessions.branchId, branchIds));
    const tables = await db.select({ id: diningTables.id }).from(diningTables).where(inArray(diningTables.branchId, branchIds));
    if (tables.length) await db.delete(tableBlocks).where(inArray(tableBlocks.tableId, tables.map((t) => t.id)));
    await db.delete(diningTables).where(inArray(diningTables.branchId, branchIds));
    for (const id of branchIds) await db.delete(branches).where(eq(branches.id, id)); // 候位名单随门店级联删除
  }
  await pool.end();
});

const at = (hhmm: string, date = "2026-12-18") => new Date(`${date}T${hhmm}:00+08:00`); // 周五
const NOW = at("19:00");
let n = 0;
const key = () => `wait-${suffix}-${++n}`;
const phone = () => `+65${86_000_000 + Math.floor(Math.random() * 900_000) * 2 + (n % 2)}`;

/** 周五 18:00 营业到次日 02:00；用餐 60 分钟，清台缓冲 10 分钟。 */
async function setup(capacities: number[] = [2, 4]) {
  const branch = await createBranch({ slug: `wl-${suffix}-${branchIds.length}`, name: { en: "Waitlist test" } });
  branchIds.push(branch.id);
  await replaceWeeklyHours(branch.id, [{ weekday: 5, opensAt: "18:00", closesAt: "02:00" }]);
  await updateBookingRules(branch.id, { ...DEFAULT_BOOKING_RULES, durationMinutes: 60, turnoverMinutes: 10, minLeadMinutes: 0 });
  const area = await createArea(branch.id, { name: { en: "Hall" } });
  const tables = [];
  for (const [i, capacityMax] of capacities.entries()) tables.push(await createTable(branch.id, { areaId: area.id, code: `T${i + 1}`, capacityMax }));
  return { branchId: branch.id, tables };
}
const add = (branchId: number, over: Record<string, unknown> = {}, now = NOW) => addToWaitlist(branchId, { name: "Lim", partySize: 2, phone: "", note: "", key: key(), ...over }, { now });
const entries = async (branchId: number, now = NOW) => (await getWaitlist(branchId, now)).entries;
const sessionsAt = (tableId: number) => db.select().from(tableSessions).where(eq(tableSessions.tableId, tableId));
const book = async (branchId: number, startAt: Date, over: Record<string, unknown> = {}) => {
  const r = await createReservationByStaff({ branchId, startAt, partySize: 2, guestName: "Booked", phone: phone(), locale: "en", idempotencyKey: key(), ...over }, { now: NOW });
  return r;
};

describe("waitlist", () => {
  test("adds once per key, normalises the phone, rejects a bad one, and quotes from the tables", async () => {
    const { branchId, tables } = await setup([2]);
    await openTable(branchId, { tableId: tables[0]!.id, durationMinutes: 30 }, NOW);
    const k = key();
    await add(branchId, { key: k, phone: "9123 4567", note: " by the door " });
    await add(branchId, { key: k, phone: "9123 4567" });
    await expect(add(branchId, { phone: "123" })).rejects.toThrow();
    // 在座的 30 分钟后走 + 10 分钟清台
    expect(await entries(branchId)).toMatchObject([{ name: "Lim", phone: "+6591234567", note: "by the door", status: "waiting", quotedMinutes: 40 }]);
  });

  test("seating opens the table, clears the phone, and cannot happen twice", async () => {
    const { branchId, tables } = await setup();
    await add(branchId, { phone: "91234567" });
    const [entry] = await entries(branchId);
    expect(await seatFromWaitlist(branchId, entry!.id, tables[0]!.id, { now: NOW })).toEqual({ ok: true });
    expect(await seatFromWaitlist(branchId, entry!.id, tables[1]!.id, { now: NOW })).toEqual({ ok: false, reason: "bad_state" });
    expect(await leaveWaitlist(branchId, entry!.id)).toEqual({ ok: false, reason: "bad_state" });
    expect(await entries(branchId)).toMatchObject([{ status: "seated", phone: null, tableCode: "T1" }]);
    expect(await sessionsAt(tables[0]!.id)).toMatchObject([{ status: "open", partySize: 2 }]);
    expect(await sessionsAt(tables[1]!.id)).toEqual([]);
  });

  test("two hosts seating the same party: exactly one table is opened", async () => {
    const { branchId, tables } = await setup([2, 2]);
    await add(branchId);
    const [entry] = await entries(branchId);
    const results = await Promise.all(tables.map((t) => seatFromWaitlist(branchId, entry!.id, t.id, { now: NOW })));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toEqual({ ok: false, reason: "bad_state" });
    expect((await Promise.all(tables.map((t) => sessionsAt(t.id)))).flat()).toHaveLength(1);
  });

  test("two parties racing for one table: one is seated, the other keeps waiting with its phone", async () => {
    const { branchId, tables } = await setup([2]);
    await add(branchId, { phone: "91230001" });
    await add(branchId, { phone: "91230002" });
    const [a, b] = await entries(branchId);
    const results = await Promise.all([a!, b!].map((e) => seatFromWaitlist(branchId, e.id, tables[0]!.id, { now: NOW })));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    const after = await entries(branchId);
    expect(after.filter((e) => e.status === "seated")).toHaveLength(1);
    expect(after.find((e) => e.status === "waiting")?.phone).toMatch(/^\+659123000/);
    expect(await sessionsAt(tables[0]!.id)).toHaveLength(1);
  });

  test("a table booked after it was shown is refused; the shorter slot the host saw is honoured", async () => {
    const { branchId, tables } = await setup([2]);
    await add(branchId);
    const [entry] = await entries(branchId);
    // 看到时是整餐空桌（until = null），点之前 19:40 被订走
    expect((await book(branchId, at("19:30"))).ok).toBe(true);
    expect(await seatFromWaitlist(branchId, entry!.id, tables[0]!.id, { now: NOW })).toEqual({ ok: false, reason: "table_booked" });
    expect((await entries(branchId))[0]!.status).toBe("waiting");
    expect((await getWaitlist(branchId, NOW)).tables).toMatchObject([{ free: true, until: at("19:30").getTime() }]);
    expect(await seatFromWaitlist(branchId, entry!.id, tables[0]!.id, { now: NOW, until: at("19:30").getTime() })).toEqual({ ok: true });
    const walkIn = (await listBlocks(branchId, { start: NOW, end: at("23:00") })).find((b) => b.source === "walk_in");
    expect(walkIn?.during.end).toEqual(at("19:30"));
  });

  test("refuses a table that is too small, occupied, archived or another branch's; leaving clears the phone", async () => {
    const { branchId, tables } = await setup([2, 8, 8]);
    const other = await setup([8]);
    await add(branchId, { partySize: 5, phone: "91234567" });
    const [entry] = await entries(branchId);
    const seat = (tableId: number, branch = branchId) => seatFromWaitlist(branch, entry!.id, tableId, { now: NOW });
    expect(await seat(tables[0]!.id)).toEqual({ ok: false, reason: "table_too_small" });
    await openTable(branchId, { tableId: tables[1]!.id }, NOW);
    expect(await seat(tables[1]!.id)).toEqual({ ok: false, reason: "table_in_use" });
    await setTableActive(branchId, tables[2]!.id, false);
    expect(await seat(tables[2]!.id)).toEqual({ ok: false, reason: "not_found" });
    expect(await seat(other.tables[0]!.id)).toEqual({ ok: false, reason: "not_found" });
    expect(await seat(other.tables[0]!.id, other.branchId)).toEqual({ ok: false, reason: "not_found" });
    expect(await leaveWaitlist(other.branchId, entry!.id)).toEqual({ ok: false, reason: "not_found" });
    expect(await leaveWaitlist(branchId, entry!.id, { now: NOW })).toEqual({ ok: true });
    expect(await leaveWaitlist(branchId, entry!.id)).toEqual({ ok: true });
    expect(await entries(branchId)).toMatchObject([{ status: "left", phone: null }]);
  });

  test("capacity cut while the host is pressing seat: checked again under the table lock", async () => {
    const { branchId, tables } = await setup([4]);
    await add(branchId, { partySize: 4 });
    const [entry] = await entries(branchId);
    const table = tables[0]!;
    let locked!: () => void;
    const isLocked = new Promise<void>((r) => (locked = r));
    // 改小容量的事务锁着桌台行还没提交时点入座：这时锁外读到的还是 4 人桌。
    // 在事务外登记 then，入座才不算「事务里发起的调用」。
    const seat = isLocked.then(() => seatFromWaitlist(branchId, entry!.id, table.id, { now: NOW }));
    await updateTable(branchId, table.id, { areaId: table.areaId, code: table.code, capacityMax: 2 }, {
      beforeShrink: async () => {
        locked();
        await new Promise((r) => setTimeout(r, 500));
      },
    });
    expect(await seat).toEqual({ ok: false, reason: "table_too_small" });
    expect((await entries(branchId))[0]!.status).toBe("waiting");
    expect(await sessionsAt(table.id)).toEqual([]);
  });

  test("belongs to the business day: still there after midnight, scrubbed once that day is over", async () => {
    const { branchId } = await setup([2]);
    await add(branchId, { name: "Night owl", phone: "91234567", note: "quiet corner" }, at("23:30"));
    expect(await entries(branchId, at("04:30", "2026-12-19"))).toMatchObject([{ name: "Night owl", status: "waiting" }]); // 02:00 打烊 + 3 小时内（D38）
    expect(await entries(branchId, at("05:30", "2026-12-19"))).toEqual([]);
    const [row] = await db.select().from(waitlistEntries).where(eq(waitlistEntries.branchId, branchId));
    expect(row).toMatchObject({ businessDate: "2026-12-18", name: ANONYMISED_NAME, phone: null, note: null, status: "left" });
  });

  test("the worker's purge scrubs yesterday's names without anyone opening the page, and leaves tonight's", async () => {
    const { branchId } = await setup([2]);
    await add(branchId, { name: "Unread", phone: "91234567" }, at("23:30"));
    const row = async () => (await db.select().from(waitlistEntries).where(eq(waitlistEntries.branchId, branchId)))[0];
    await purgeWaitlists(at("04:30", "2026-12-19")); // 还是同一个营业日（02:00 打烊 + 3 小时，D38）
    expect(await row()).toMatchObject({ name: "Unread", status: "waiting" });
    await purgeWaitlists(at("05:30", "2026-12-19"));
    expect(await row()).toMatchObject({ name: ANONYMISED_NAME, phone: null, status: "left" });
  });

  test("one branch failing does not stop the purge of the others, and branches with nothing to scrub are not visited", async () => {
    const [bad, good, idle] = [await setup([2]), await setup([2]), await setup([2])];
    for (const b of [bad, good]) await add(b.branchId, { name: "Still here", phone: "91234567" }, at("23:30"));
    const original = businessDay.currentBusinessDate;
    const spy = vi.spyOn(businessDay, "currentBusinessDate").mockImplementation((branch, now) => (branch.id === bad.branchId ? Promise.reject(new Error("boom")) : original(branch, now)));
    const row = async (branchId: number) => (await db.select().from(waitlistEntries).where(eq(waitlistEntries.branchId, branchId)))[0];
    try {
      await expect(purgeWaitlists(at("05:30", "2026-12-19"))).rejects.toThrow(/1 家门店清理失败.*boom/);
      expect(await row(good.branchId)).toMatchObject({ name: ANONYMISED_NAME, phone: null });
      expect(await row(bad.branchId)).toMatchObject({ name: "Still here" });
      const visited = spy.mock.calls.map(([branch]) => branch.id);
      expect(visited).toContain(good.branchId);
      expect(visited).not.toContain(idle.branchId);
      // 清完的门店下一轮不再访问。
      spy.mockClear();
      await purgeWaitlists(at("02:30", "2026-12-19")).catch(() => {});
      expect(spy.mock.calls.map(([branch]) => branch.id)).not.toContain(good.branchId);
    } finally {
      spy.mockRestore();
      await purgeWaitlists(at("02:30", "2026-12-19"));
    }
  });
});

describe("business day and timeline", () => {
  test("a 00:30 booking is listed under the night it belongs to; a preferred table is honoured or refused", async () => {
    const { branchId, tables } = await setup([2, 2]);
    const late = await book(branchId, at("00:30", "2026-12-19"), { tableId: tables[1]!.id });
    expect(late).toMatchObject({ ok: true, tableId: tables[1]!.id });
    expect((await listReservationsOnDate(branchId, "2026-12-18")).map((r) => r.table?.code)).toEqual(["T2"]);
    expect(await listReservationsOnDate(branchId, "2026-12-19")).toEqual([]);
    // 点的那张桌被占了：不换别的桌，按「刚被订走」返回
    expect(await book(branchId, at("00:30", "2026-12-19"), { tableId: tables[1]!.id })).toMatchObject({ ok: false, reason: "slot_taken" });
  });

  test("timeline: overnight opening hours, seated bookings tied to their session, walk-ins separate", async () => {
    const { branchId, tables } = await setup([2, 2]);
    const booked = await book(branchId, at("19:30"), { tableId: tables[0]!.id });
    if (!booked.ok) throw new Error(booked.reason);
    expect((await seatReservation(branchId, booked.reservation.id, { now: NOW })).ok).toBe(true);
    await openTable(branchId, { tableId: tables[1]!.id, partySize: 1 }, NOW);
    const timeline = (await getTimeline(branchId, "2026-12-18", at("19:30")))!;
    expect(timeline.open).toEqual([{ start: at("18:00").getTime(), end: at("02:00", "2026-12-19").getTime() }]);
    expect(timeline.tables.map((t) => t.code)).toEqual(["T1", "T2"]);
    expect(timeline.sessions.map((s) => [s.tableId, s.reservationId])).toEqual([
      [tables[0]!.id, booked.reservation.id],
      [tables[1]!.id, null],
    ]);
    expect((await getTimeline(branchId, "2026-12-19", at("19:30")))!).toMatchObject({ open: [], sessions: [] });
  });

  test("a busy day: 100 bookings come back with their tables", async () => {
    const { branchId, tables } = await setup(Array(25).fill(2));
    // 跨午夜的一晚：四轮，最后一轮在次日 00:00
    const starts = [at("19:30"), at("21:00"), at("22:30"), at("00:00", "2026-12-19")];
    for (const start of starts) await Promise.all(tables.map((t) => book(branchId, start, { tableId: t.id })));
    const rows = await listReservationsOnDate(branchId, "2026-12-18");
    expect(rows).toHaveLength(100);
    expect(rows.every((r) => r.table !== null)).toBe(true);
  }, 30_000);
});
