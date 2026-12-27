import { eq, inArray, like, or, sql } from "drizzle-orm";
import { ZodError } from "zod";
import { afterAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { createArea, createTable, getActiveBlockByRef } from "@/modules/branch-tables";
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createBranch, replaceWeeklyHours, setBranchActive } from "@/modules/branches";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { getMemberByPhone } from "@/modules/members";
import { notificationOutbox } from "@/modules/notifications/schema"; // eslint-disable-line no-restricted-imports -- 测试清理与断言
import { createReservation, createReservationByStaff, LIMITS, type CreateReservationResult } from "./create";
import { getReservationByPublicCode, isPublicCode, PUBLIC_CODE_PATTERN } from "./public";
import { getStaffFloor, listReservationsOnDate, updateReservationDetails, getStaffBookingSlots, changeReservationTime, type ManageResult } from "./manage";
import { DEFAULT_BOOKING_RULES } from "./rules";
import { addToWaitlist } from "./waitlist";
import { reservations } from "./schema";
import { getBookingRules, updateBookingRules } from "./service";

// M5.0 老板拍板落地里属于订座模块的部分：D1 缓冲默认值、D8 备注、D12 员工代客订座 / 改信息、D19 公开编号。

const suffix = Math.random().toString(36).slice(2, 8);
const branchIds: number[] = [];
const phones: string[] = [];

afterAll(async () => {
  if (branchIds.length) {
    const resv = await db.select({ id: reservations.id }).from(reservations).where(inArray(reservations.branchId, branchIds));
    if (resv.length) await db.delete(notificationOutbox).where(or(...resv.map((r) => like(notificationOutbox.dedupeKey, `reservation:${r.id}:%`))));
    await db.delete(reservations).where(inArray(reservations.branchId, branchIds));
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
  if (phones.length) await db.execute(sql`delete from members where phone in (${sql.join(phones.map((p) => sql`${p}`), sql`, `)})`);
  await pool.end();
});

const NOW = new Date("2026-12-14T12:00:00+08:00"); // 周一；2026-12-18 是周五
const FRIDAY = { weekday: 5, opensAt: "18:00", closesAt: "22:00" };
const DAY = "2026-12-18";
const at = (hhmm: string, date = DAY) => new Date(`${date}T${hhmm}:00+08:00`);

const base = 80_000_000 + Math.floor(Math.random() * 9_000_000);
let counter = 0;
const nextPhone = () => {
  const p = `+65${base + ++counter * 7}`;
  phones.push(p);
  return p;
};
const nextKey = () => `key-${suffix}-${++counter}`;

/** 新门店：周五 18:00–22:00，用餐 60 分钟、无最短提前量；缓冲用 over 指定（默认 0，方便算时间）。 */
async function setup(capacities: number[] = [2, 4], over: Partial<typeof DEFAULT_BOOKING_RULES> = {}) {
  const branch = await createBranch({ slug: `m50-${suffix}-${branchIds.length}`, name: { en: "M50 test", zh: "M50 测试" } });
  branchIds.push(branch.id);
  await replaceWeeklyHours(branch.id, [FRIDAY]);
  await updateBookingRules(branch.id, { ...DEFAULT_BOOKING_RULES, durationMinutes: 60, minLeadMinutes: 0, turnoverMinutes: 0, ...over });
  const area = await createArea(branch.id, { name: { en: "Hall" } });
  const tables = [];
  for (const [i, capacityMax] of capacities.entries()) tables.push(await createTable(branch.id, { areaId: area.id, code: `T${i + 1}`, capacityMax }));
  return { branchId: branch.id, tables };
}

const okOf = (r: CreateReservationResult) => {
  if (!r.ok) throw new Error(`expected ok, got ${r.reason}`);
  return r;
};
const input = (branchId: number, hhmm: string, over: Record<string, unknown> = {}) => ({
  branchId,
  startAt: at(hhmm),
  partySize: 2,
  guestName: "Alex Tan",
  phone: nextPhone(),
  locale: "en",
  idempotencyKey: nextKey(),
  ...over,
});
const book = async (branchId: number, hhmm: string, over: Record<string, unknown> = {}) => okOf(await createReservation(input(branchId, hhmm, over), { now: NOW }));
const staffBook = (branchId: number, hhmm: string, over: Record<string, unknown> = {}, now = NOW) =>
  createReservationByStaff(input(branchId, hhmm, { idempotencyKey: `staff:${nextKey()}`, ...over }), { now });
const succeeded = (r: ManageResult) => {
  if (!r.ok) throw new Error(`expected ok, got ${r.reason}`);
  return r;
};
const row = async (id: number) => (await db.select().from(reservations).where(eq(reservations.id, id)))[0]!;

describe("D1: turnover buffer defaults to 10 minutes", () => {
  test("code default is 10", () => {
    expect(DEFAULT_BOOKING_RULES.turnoverMinutes).toBe(10);
  });

  test("a branch with no saved rules gets 10, and a booking there holds the table for duration + 10", async () => {
    const branch = await createBranch({ slug: `m50-d1-${suffix}`, name: { en: "D1" } });
    branchIds.push(branch.id);
    expect((await getBookingRules(branch.id)).turnoverMinutes).toBe(10);
    await replaceWeeklyHours(branch.id, [FRIDAY]);
    const area = await createArea(branch.id, { name: { en: "Hall" } });
    await createTable(branch.id, { areaId: area.id, code: "T1", capacityMax: 4 });
    const r = okOf(await createReservation({ ...input(branch.id, "19:00"), startAt: at("19:00") }, { now: NOW }));
    const block = (await getActiveBlockByRef(branch.id, "reservation", r.reservation.id))!;
    // 默认用餐 90 分钟 + 缓冲 10 分钟
    expect(block.during.end.getTime() - block.during.start.getTime()).toBe((DEFAULT_BOOKING_RULES.durationMinutes + 10) * 60_000);
  });

  test("the database column default is 10 too, and a saved value is left alone", async () => {
    const [def] = (await db.execute(sql`select column_default from information_schema.columns where table_name = 'reservation_rules' and column_name = 'turnover_minutes'`)).rows as { column_default: string }[];
    expect(def?.column_default).toBe("10");
    const { branchId } = await setup([4], { turnoverMinutes: 0 }); // 经理存了 0：不能被默认值覆盖
    expect((await getBookingRules(branchId)).turnoverMinutes).toBe(0);
  });
});

describe("D8: reservation note", () => {
  test("is stored trimmed, empty becomes null, and 200 characters is the limit", async () => {
    const { branchId } = await setup([4, 4, 4, 4]);
    const withNote = await book(branchId, "18:00", { note: "  High chair please  " });
    expect(withNote.reservation.note).toBe("High chair please");
    expect((await book(branchId, "18:00", { note: "   " })).reservation.note).toBeNull();
    expect((await book(branchId, "18:00")).reservation.note).toBeNull();
    expect((await book(branchId, "18:00", { note: "字".repeat(200) })).reservation.note).toHaveLength(200);
    await expect(createReservation(input(branchId, "18:00", { note: "x".repeat(201) }), { now: NOW })).rejects.toBeInstanceOf(ZodError);
    expect(await db.select().from(reservations).where(eq(reservations.branchId, branchId))).toHaveLength(4); // 超长的什么都没写
  });

  test("the database refuses an over-long note even when written around the service", async () => {
    const { branchId } = await setup([4]);
    const r = await book(branchId, "18:00");
    await expect(db.update(reservations).set({ note: "x".repeat(201) }).where(eq(reservations.id, r.reservation.id))).rejects.toThrow();
  });

  test("a retry with the same key but another note is a conflict; the same note replays", async () => {
    const { branchId } = await setup([4, 4]);
    const first = input(branchId, "18:00", { note: "window seat" });
    const a = okOf(await createReservation(first, { now: NOW }));
    expect(okOf(await createReservation(first, { now: NOW })).reservation.id).toBe(a.reservation.id);
    const changed = await createReservation({ ...first, note: "other" }, { now: NOW });
    expect(changed).toMatchObject({ ok: false, reason: "idempotency_conflict" });
  });

  test("shows in the staff list and on the floor board for a reserved and a seated table", async () => {
    const { branchId } = await setup([4]);
    const r = await book(branchId, "18:00", { note: "birthday cake" });
    const list = await listReservationsOnDate(branchId, DAY);
    expect(list.find((x) => x.id === r.reservation.id)?.note).toBe("birthday cake");
    const floor = await getStaffFloor(branchId, at("17:30"));
    expect(floor.tables[0]?.reservation).toMatchObject({ id: r.reservation.id, note: "birthday cake" });
  });
});

describe("D12: staff phone booking", () => {
  test("skips the guest-side limits: no lead time, no max-days, no per-phone caps, no rate limit", async () => {
    const { branchId } = await setup(Array<number>(30).fill(4), { minLeadMinutes: 240, maxDaysAhead: 7 });
    // 提前量：开始前 30 分钟（食客要提前 4 小时）
    const soon = await staffBook(branchId, "18:00", {}, at("17:30"));
    expect(soon.ok).toBe(true);
    expect(await createReservation(input(branchId, "19:00"), { now: at("18:45") })).toMatchObject({ ok: false, reason: "slot_unavailable" });
    // 最远天数：食客订不了 30 天后，员工可以（找一个营业的周五）
    const far = new Date("2027-01-15T19:00:00+08:00"); // 周五，距 NOW 超过 7 天
    expect(await createReservation({ ...input(branchId, "19:00"), startAt: far }, { now: NOW })).toMatchObject({ ok: false, reason: "slot_unavailable" });
    expect((await createReservationByStaff({ ...input(branchId, "19:00", { idempotencyKey: `staff:${nextKey()}` }), startAt: far }, { now: NOW })).ok).toBe(true);
    // 每个号码每天最多 N 个、速率限制：同一个号码订超过上限
    const phone = nextPhone();
    for (let i = 0; i < LIMITS.perPhonePerDay + 2; i++) expect((await staffBook(branchId, i % 2 ? "18:00" : "20:00", { phone })).ok).toBe(true);
    for (let i = 0; i < LIMITS.phoneAttempts + 3; i++) expect((await staffBook(branchId, "21:00", { phone })).ok).toBe(true);
  });

  test("still needs a real slot: outside opening hours or already past is refused", async () => {
    const { branchId } = await setup([4]);
    expect(await staffBook(branchId, "12:00")).toMatchObject({ ok: false, reason: "slot_unavailable" });
    expect(await staffBook(branchId, "18:00", {}, at("18:30"))).toMatchObject({ ok: false, reason: "slot_unavailable" });
  });

  test("uses the same table picking: smallest fitting table, and a full house is a clean slot_taken", async () => {
    const { branchId, tables } = await setup([2, 4]);
    const a = okOf(await staffBook(branchId, "19:00"));
    expect(a.tableId).toBe(tables[0]!.id);
    const b = okOf(await staffBook(branchId, "19:00"));
    expect(b.tableId).toBe(tables[1]!.id);
    expect(await staffBook(branchId, "19:00")).toMatchObject({ ok: false, reason: "slot_taken" });
  });

  test("the staff key is its own namespace and a double click books once", async () => {
    const { branchId } = await setup([4, 4]);
    const body = input(branchId, "19:00", { idempotencyKey: `staff:${nextKey()}` });
    const results = await Promise.all(Array.from({ length: 5 }, () => createReservationByStaff(body, { now: NOW })));
    const ids = new Set(results.map((r) => okOf(r).reservation.id));
    expect(ids.size).toBe(1);
    expect(await db.select().from(reservations).where(eq(reservations.branchId, branchId))).toHaveLength(1);
  });

  test("staff and guests racing for the last table: exactly one wins and nothing is left behind by the loser", async () => {
    const { branchId } = await setup([4]);
    const jobs = Array.from({ length: 20 }, (_, i) =>
      i % 2 ? staffBook(branchId, "19:00") : createReservation(input(branchId, "19:00"), { now: NOW, clientKey: `ip-${i}` }),
    );
    const results = await Promise.all(jobs);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok && r.reason === "slot_taken")).toHaveLength(19);
    expect(await db.select().from(reservations).where(eq(reservations.branchId, branchId))).toHaveLength(1);
  });

  test("slots for staff ignore the guest lead time", async () => {
    const { branchId } = await setup([4], { minLeadMinutes: 240 });
    const staff = await getStaffBookingSlots(branchId, DAY, 2, at("17:30"));
    expect(staff.length).toBeGreaterThan(0);
  });

  describe("editing", () => {
    test("name, phone and note change in place; a new phone number becomes a member; nothing is sent to the guest", async () => {
      const { branchId } = await setup([4]);
      const r = await book(branchId, "19:00");
      const outboxBefore = await db.select().from(notificationOutbox).where(like(notificationOutbox.dedupeKey, `reservation:${r.reservation.id}:%`));
      const newPhone = nextPhone();
      const res = succeeded(await updateReservationDetails(branchId, r.reservation.id, { partySize: 2, guestName: "Sam Lee", phone: newPhone, note: "quiet corner" }));
      expect(res.changed).toBe(true);
      expect(await row(r.reservation.id)).toMatchObject({ guestName: "Sam Lee", phone: newPhone, note: "quiet corner", partySize: 2 });
      expect(await getMemberByPhone(newPhone)).toMatchObject({ name: "Sam Lee" });
      const outboxAfter = await db.select().from(notificationOutbox).where(like(notificationOutbox.dedupeKey, `reservation:${r.reservation.id}:%`));
      expect(outboxAfter).toHaveLength(outboxBefore.length);
    });

    test("nothing changed is reported as such; empty note clears it", async () => {
      const { branchId } = await setup([4]);
      const r = await book(branchId, "19:00", { note: "x" });
      const same = { partySize: 2, guestName: "Alex Tan", phone: r.reservation.phone, note: "x" };
      expect(succeeded(await updateReservationDetails(branchId, r.reservation.id, same)).changed).toBe(false);
      succeeded(await updateReservationDetails(branchId, r.reservation.id, { ...same, note: "" }));
      expect((await row(r.reservation.id)).note).toBeNull();
    });

    test("a bigger party that still fits the table keeps the table", async () => {
      const { branchId, tables } = await setup([4, 6]);
      const r = await book(branchId, "19:00", { partySize: 2 });
      const res = succeeded(await updateReservationDetails(branchId, r.reservation.id, { partySize: 4, guestName: "Alex Tan", phone: r.reservation.phone, note: null }));
      expect(res.reservation.partySize).toBe(4);
      expect((await getActiveBlockByRef(branchId, "reservation", r.reservation.id))!.tableId).toBe(r.tableId);
      expect(r.tableId).toBe(tables[0]!.id);
    });

    test("a party too big for the current table is moved to a free bigger table at the same time; the old table is released", async () => {
      const { branchId, tables } = await setup([2, 6]);
      const r = await book(branchId, "19:00", { partySize: 2 });
      expect(r.tableId).toBe(tables[0]!.id);
      const before = (await getActiveBlockByRef(branchId, "reservation", r.reservation.id))!;
      succeeded(await updateReservationDetails(branchId, r.reservation.id, { partySize: 5, guestName: "Alex Tan", phone: r.reservation.phone, note: null }));
      const after = (await getActiveBlockByRef(branchId, "reservation", r.reservation.id))!;
      expect(after.tableId).toBe(tables[1]!.id);
      expect(after.during.start.getTime()).toBe(before.during.start.getTime());
      expect(after.during.end.getTime()).toBe(before.during.end.getTime());
      // 旧桌空出来了：同时段还能再订 2 人
      expect(okOf(await staffBook(branchId, "19:00")).tableId).toBe(tables[0]!.id);
    });

    test("no bigger table free: party_no_table, and everything stays exactly as it was", async () => {
      const { branchId, tables } = await setup([2, 6]);
      const small = await book(branchId, "19:00", { partySize: 2 });
      okOf(await createReservation(input(branchId, "19:00", { partySize: 5 }), { now: NOW })); // 占住大桌
      const res = await updateReservationDetails(branchId, small.reservation.id, { partySize: 5, guestName: "Changed", phone: small.reservation.phone, note: "n" });
      expect(res).toMatchObject({ ok: false, reason: "party_no_table" });
      expect(await row(small.reservation.id)).toMatchObject({ partySize: 2, guestName: "Alex Tan", note: null });
      expect((await getActiveBlockByRef(branchId, "reservation", small.reservation.id))!.tableId).toBe(tables[0]!.id);
    });

    test("only confirmed bookings can be edited; other branches' bookings are not found; bad input throws", async () => {
      const { branchId } = await setup([4, 4]);
      const other = await setup([4]);
      const r = await book(branchId, "19:00");
      const d = { partySize: 2, guestName: "Alex Tan", phone: r.reservation.phone, note: "n" };
      expect(await updateReservationDetails(other.branchId, r.reservation.id, d)).toMatchObject({ ok: false, reason: "not_found" });
      await db.update(reservations).set({ status: "cancelled" }).where(eq(reservations.id, r.reservation.id));
      expect(await updateReservationDetails(branchId, r.reservation.id, d)).toMatchObject({ ok: false, reason: "bad_state" });
      await expect(updateReservationDetails(branchId, r.reservation.id, { ...d, note: "x".repeat(201) })).rejects.toBeInstanceOf(ZodError);
      await expect(updateReservationDetails(branchId, r.reservation.id, { ...d, partySize: 0 })).rejects.toBeInstanceOf(ZodError);
    });

    test("two edits growing different parties into the only big table at once: exactly one gets it", async () => {
      const { branchId } = await setup([2, 2, 6]);
      const a = await book(branchId, "19:00");
      const b = await book(branchId, "19:00");
      const grow = (r: typeof a) => updateReservationDetails(branchId, r.reservation.id, { partySize: 5, guestName: "Alex Tan", phone: r.reservation.phone, note: null });
      const results = await Promise.all([grow(a), grow(b)]);
      expect(results.filter((r) => r.ok)).toHaveLength(1);
      expect(results.filter((r) => !r.ok && r.reason === "party_no_table")).toHaveLength(1);
    });
  });
});

describe("D19: public reservation code", () => {
  test("every booking gets a 24-hex code that is unique, not derived from the id, and never reused", async () => {
    const { branchId } = await setup([4, 4, 4, 4, 4, 4, 4, 4, 4, 4]);
    const made = await Promise.all(Array.from({ length: 10 }, () => book(branchId, "19:00")));
    const codes = made.map((r) => r.reservation.publicCode);
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) {
      expect(c).toMatch(PUBLIC_CODE_PATTERN);
      expect(isPublicCode(c)).toBe(true);
    }
    for (const r of made) expect(r.reservation.publicCode).not.toContain(String(r.reservation.id).padStart(4, "0"));
  });

  test("the confirmation message carries the code and (only when APP_URL is set) the link", async () => {
    const { branchId } = await setup([4, 4]);
    const prev = process.env.APP_URL;
    try {
      process.env.APP_URL = "https://panda.example/";
      const r = await book(branchId, "19:00");
      const [msg] = await db.select().from(notificationOutbox).where(eq(notificationOutbox.dedupeKey, `reservation:${r.reservation.id}:confirmed`));
      expect(msg?.params).toMatchObject({ publicCode: r.reservation.publicCode, confirmUrl: `https://panda.example/book/r/${r.reservation.publicCode}` });
      delete process.env.APP_URL;
      const r2 = await book(branchId, "19:00");
      const [msg2] = await db.select().from(notificationOutbox).where(eq(notificationOutbox.dedupeKey, `reservation:${r2.reservation.id}:confirmed`));
      expect(msg2?.params).toMatchObject({ publicCode: r2.reservation.publicCode });
      expect((msg2?.params as Record<string, unknown>).confirmUrl).toBeUndefined();
    } finally {
      if (prev === undefined) delete process.env.APP_URL;
      else process.env.APP_URL = prev;
    }
  });

  test("lookup returns what the guest entered plus branch info, and nothing that identifies others (no phone, no id)", async () => {
    const { branchId } = await setup([4]);
    const r = await book(branchId, "19:00", { note: "window seat", partySize: 3 });
    const found = await getReservationByPublicCode(r.reservation.publicCode);
    expect(found).toMatchObject({ status: "confirmed", partySize: 3, guestName: "Alex Tan", note: "window seat", branch: { name: { en: "M50 test" } } });
    expect(found?.startAt.getTime()).toBe(at("19:00").getTime());
    const flat = JSON.stringify(found);
    expect(flat).not.toContain(r.reservation.phone);
    expect(found).not.toHaveProperty("id");
    expect(found).not.toHaveProperty("phone");
    // 状态跟着预订走
    await db.update(reservations).set({ status: "cancelled" }).where(eq(reservations.id, r.reservation.id));
    expect((await getReservationByPublicCode(r.reservation.publicCode))?.status).toBe("cancelled");
  });

  test("unknown and malformed codes are both null; malformed ones never reach the database", async () => {
    expect(await getReservationByPublicCode("0".repeat(24))).toBeNull();
    for (const bad of ["", "123", "ABCDEF0123456789ABCDEF01", "0".repeat(25), "g".repeat(24), "' or 1=1 --", "../../etc/passwd"]) {
      expect(isPublicCode(bad)).toBe(false);
      expect(await getReservationByPublicCode(bad)).toBeNull();
    }
  });

  test("the column has a database default and a unique index, so no write path can forget it or reuse one", async () => {
    const { branchId } = await setup([4]);
    const r = await book(branchId, "19:00");
    await expect(db.update(reservations).set({ publicCode: r.reservation.publicCode }).where(eq(reservations.branchId, -1))).resolves.toBeDefined();
    const other = await book(branchId, "21:00", { phone: nextPhone() });
    await expect(db.update(reservations).set({ publicCode: r.reservation.publicCode }).where(eq(reservations.id, other.reservation.id))).rejects.toThrow();
  });
});

test("停业门店：不接候位、不接员工代订、不能改订座时间（M17 定为规则）", async () => {
  const { branchId } = await setup();
  const made = okOf(await staffBook(branchId, "19:00"));
  await setBranchActive(branchId, false);
  expect(await addToWaitlist(branchId, { name: "Walk in", partySize: 2, phone: "", note: "", key: nextKey() + "-wait" }, { now: NOW })).toEqual({ ok: false });
  expect(await staffBook(branchId, "20:00")).toMatchObject({ ok: false, reason: "slot_unavailable" });
  expect(await changeReservationTime(branchId, made.reservation.id, new Date(made.reservation.startAt.getTime() + 3_600_000), { now: NOW })).toMatchObject({ ok: false, reason: "branch_closed" });
});
