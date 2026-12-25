import { eq, inArray } from "drizzle-orm";
import { ZodError } from "zod";
import { afterAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { createArea, createTable, listBlocks } from "@/modules/branch-tables";
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createBranch, replaceWeeklyHours, setBranchActive } from "@/modules/branches";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { notificationOutbox } from "@/modules/notifications/schema"; // eslint-disable-line no-restricted-imports -- 测试清理与断言：通知确实在同一事务里入队
import { createReservation, LIMITS, type CreateReservationResult } from "./create";
import { changeTimeByGuest } from "./guest";
import { changeReservationTime } from "./manage";
import { DEFAULT_BOOKING_RULES } from "./rules";
import { reservations } from "./schema";
import { updateBookingRules } from "./service";

const suffix = Math.random().toString(36).slice(2, 8);
const branchIds: number[] = [];

afterAll(async () => {
  if (branchIds.length) {
    const resv = await db.select({ id: reservations.id }).from(reservations).where(inArray(reservations.branchId, branchIds));
    if (resv.length)
      await db.delete(notificationOutbox).where(
        inArray(
          notificationOutbox.dedupeKey,
          resv.map((r) => `reservation:${r.id}:confirmed`),
        ),
      );
    const tables = await db.select({ id: diningTables.id }).from(diningTables).where(inArray(diningTables.branchId, branchIds));
    if (tables.length)
      await db.delete(tableBlocks).where(
        inArray(
          tableBlocks.tableId,
          tables.map((t) => t.id),
        ),
      );
    for (const id of branchIds) await db.delete(branches).where(eq(branches.id, id)); // 预订、区域、桌台、规则随门店级联删除
  }
  await pool.end();
});

const NOW = new Date("2026-12-14T12:00:00+08:00"); // 周一；2026-12-18 是周五，12-19 周六
const FRIDAY = { weekday: 5, opensAt: "18:00", closesAt: "22:00" };
const at = (iso: string) => new Date(iso);
const SLOT = at("2026-12-18T19:00:00+08:00");

// 手机号：每次测试运行一个随机号段，保证和库里别的数据（含上次没清干净的）不冲突。
const base = 80_000_000 + Math.floor(Math.random() * 9_000_000);
let counter = 0;
const nextPhone = () => `+65${base + ++counter * 7}`;
const nextKey = () => `key-${suffix}-${++counter}`;

/** 新门店：周五 18:00–22:00，用餐 60 分钟、无缓冲、无最短提前量；tables 给每张桌的容量。 */
async function setup(capacities: number[] = [2, 4], over: Partial<typeof DEFAULT_BOOKING_RULES> = {}, hours = [FRIDAY]) {
  const branch = await createBranch({ slug: `crt-${suffix}-${branchIds.length}`, name: { en: "Create test", zh: "创建测试" } });
  branchIds.push(branch.id);
  await replaceWeeklyHours(branch.id, hours);
  await updateBookingRules(branch.id, { ...DEFAULT_BOOKING_RULES, turnoverMinutes: 0, durationMinutes: 60, minLeadMinutes: 0, ...over });
  const area = await createArea(branch.id, { name: { en: "Hall" } });
  const tables = [];
  for (const [i, capacityMax] of capacities.entries()) tables.push(await createTable(branch.id, { areaId: area.id, code: `T${i + 1}`, capacityMax }));
  return { branchId: branch.id, tables };
}

const req = (branchId: number, over: Record<string, unknown> = {}) => ({
  branchId,
  startAt: SLOT,
  partySize: 2,
  guestName: "Alex Tan",
  phone: nextPhone(),
  locale: "en",
  idempotencyKey: nextKey(),
  ...over,
});
const book = (branchId: number, over: Record<string, unknown> = {}, opts: { clientKey?: string } = {}) =>
  createReservation(req(branchId, over), { now: NOW, ...opts });
const okOf = (r: CreateReservationResult) => {
  if (!r.ok) throw new Error(`expected ok, got ${r.reason}`);
  return r;
};
const outboxFor = (phones: string[]) => db.select().from(notificationOutbox).where(inArray(notificationOutbox.recipient, phones));

describe("createReservation: happy path", () => {
  test("picks the smallest table that fits, holds it for duration + turnover, and queues the confirmation in the same transaction", async () => {
    const { branchId, tables } = await setup([4, 2, 6], { turnoverMinutes: 15 });
    const [big, small] = [tables[0]!, tables[1]!];
    const input = req(branchId, { partySize: 2, locale: "zh", guestName: "  陈小明 " });
    const r = okOf(await createReservation(input, { now: NOW }));

    expect(r.replayed).toBe(false);
    expect(r.tableId).toBe(small.id); // 2 人 → 2 人桌，不占 4 人桌
    expect(r.reservation).toMatchObject({ branchId, partySize: 2, status: "confirmed", locale: "zh", guestName: "陈小明", brandId: 1, idempotencyKey: input.idempotencyKey });
    expect(r.reservation.startAt).toEqual(SLOT);
    expect(r.reservation.endAt).toEqual(at("2026-12-18T20:00:00+08:00"));

    const blocks = await listBlocks(branchId, { start: at("2026-12-18T00:00:00+08:00"), end: at("2026-12-19T00:00:00+08:00") });
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({ tableId: small.id, source: "reservation", refId: r.reservation.id, active: true });
    expect(blocks[0]!.during).toEqual({ start: SLOT, end: at("2026-12-18T20:15:00+08:00") }); // 60 分钟 + 15 分钟清台缓冲

    const [msg] = await outboxFor([input.phone]);
    expect(msg).toMatchObject({ status: "pending", channel: "whatsapp", locale: "zh", template: "reservation_confirmed", dedupeKey: `reservation:${r.reservation.id}:confirmed` });
    expect(msg!.params).toMatchObject({ guestName: "陈小明", branchName: "创建测试", partySize: 2, timeZone: "Asia/Singapore", startAt: SLOT.toISOString() });

    // 4 人：2 人桌坐不下，用 4 人桌（不是 6 人桌）
    expect(okOf(await book(branchId, { partySize: 4 })).tableId).toBe(big.id);
  });

  test("second booking for the same slot moves on to the next table; the third gets a clean slot_taken with nearby alternatives", async () => {
    const { branchId, tables } = await setup([2, 4]);
    expect(okOf(await book(branchId)).tableId).toBe(tables[0]!.id);
    expect(okOf(await book(branchId)).tableId).toBe(tables[1]!.id);
    const third = await book(branchId);
    expect(third).toMatchObject({ ok: false, reason: "slot_taken" });
    if (third.ok || third.reason !== "slot_taken") throw new Error("unreachable");
    expect(third.alternatives.length).toBeGreaterThan(0);
    expect(third.alternatives.length).toBeLessThanOrEqual(3);
    expect(third.alternatives.some((d) => d.getTime() === SLOT.getTime())).toBe(false);
    // 19:00 占用到 20:00：离 19:00 最近的空起点是 18:00 和 20:00（各差 60 分钟），然后是 20:30
    expect(third.alternatives).toEqual([at("2026-12-18T18:00:00+08:00"), at("2026-12-18T20:00:00+08:00"), at("2026-12-18T20:30:00+08:00")]);
  });

  test("unknown locale is stored as the default locale; a booking after midnight belongs to the previous business day", async () => {
    const { branchId } = await setup([2], {}, [{ weekday: 5, opensAt: "18:00", closesAt: "02:00" }]);
    const r = okOf(await book(branchId, { startAt: at("2026-12-19T00:30:00+08:00"), locale: "fr" }));
    expect(r.reservation.locale).toBe("en");
    expect(r.reservation.startAt).toEqual(at("2026-12-19T00:30:00+08:00"));
  });
});

describe("createReservation: idempotency", () => {
  test("the same key returns the same reservation: no second reservation, block or message", async () => {
    const { branchId } = await setup([2]);
    const input = req(branchId);
    const first = okOf(await createReservation(input, { now: NOW }));
    const second = okOf(await createReservation(input, { now: NOW }));
    expect(second.replayed).toBe(true);
    expect(second.reservation.id).toBe(first.reservation.id);
    expect(second.tableId).toBe(first.tableId);
    expect(await db.select().from(reservations).where(eq(reservations.branchId, branchId))).toHaveLength(1);
    expect(await outboxFor([input.phone])).toHaveLength(1);
    expect(await listBlocks(branchId, { start: SLOT, end: at("2026-12-18T21:00:00+08:00") })).toHaveLength(1);
  });

  test("a retry still replays even when the slot is full now (and is not counted against the rate limit)", async () => {
    const { branchId } = await setup([2]);
    const input = req(branchId);
    const first = okOf(await createReservation(input, { now: NOW, clientKey: `ip-${suffix}-replay` }));
    for (let i = 0; i < LIMITS.ipAttempts + 5; i++) {
      expect(okOf(await createReservation(input, { now: NOW, clientKey: `ip-${suffix}-replay` })).reservation.id).toBe(first.reservation.id);
    }
  });

  test("the same key sent 6 times at once creates exactly one reservation", async () => {
    const { branchId } = await setup([2, 2]);
    const input = req(branchId);
    const results = await Promise.all(Array.from({ length: 6 }, () => createReservation(input, { now: NOW })));
    const ids = new Set(results.map((r) => okOf(r).reservation.id));
    expect(ids.size).toBe(1);
    expect(results.filter((r) => r.ok && !r.replayed)).toHaveLength(1);
    expect(await db.select().from(reservations).where(eq(reservations.branchId, branchId))).toHaveLength(1);
    expect(await listBlocks(branchId, { start: SLOT, end: at("2026-12-18T21:00:00+08:00") })).toHaveLength(1);
  });

  test("a key reused with different content is a conflict and does not reveal the other booking", async () => {
    const { branchId } = await setup([2]);
    const input = req(branchId);
    okOf(await createReservation(input, { now: NOW }));
    expect(await createReservation({ ...input, phone: nextPhone() }, { now: NOW })).toEqual({ ok: false, reason: "idempotency_conflict" });
    expect(await createReservation({ ...input, partySize: 1 }, { now: NOW })).toEqual({ ok: false, reason: "idempotency_conflict" });
  });
});

describe("createReservation: concurrency (acceptance)", () => {
  test("20 requests at once for the only table: exactly 1 succeeds, 19 get a clean slot_taken, nothing is left behind by the losers", async () => {
    const { branchId } = await setup([4]);
    const inputs = Array.from({ length: 20 }, () => req(branchId, { partySize: 3 }));
    const results = await Promise.all(inputs.map((i) => createReservation(i, { now: NOW })));

    expect(results.filter((r) => r.ok)).toHaveLength(1);
    const lost = results.filter((r) => !r.ok);
    expect(lost).toHaveLength(19);
    for (const r of lost) expect(r).toMatchObject({ ok: false, reason: "slot_taken", alternatives: expect.any(Array) });

    // 输家的预订行、占桌、通知都随事务回滚了
    expect(await db.select().from(reservations).where(eq(reservations.branchId, branchId))).toHaveLength(1);
    expect(await listBlocks(branchId, { start: SLOT, end: at("2026-12-18T21:00:00+08:00") })).toHaveLength(1);
    expect(await outboxFor(inputs.map((i) => i.phone))).toHaveLength(1);
  });

  test("20 requests at once for 2 tables: exactly 2 succeed on different tables (a loser retries the next table)", async () => {
    const { branchId, tables } = await setup([2, 2]);
    const results = await Promise.all(Array.from({ length: 20 }, () => book(branchId)));
    const won = results.filter((r) => r.ok);
    expect(won).toHaveLength(2);
    expect(new Set(won.map((r) => (r.ok ? r.tableId : null)))).toEqual(new Set(tables.map((t) => t.id)));
    expect(results.filter((r) => !r.ok && r.reason === "slot_taken")).toHaveLength(18);
  });
});

describe("saving new hours while bookings are in flight", () => {
  test("booking and both reschedules wait for the save and are checked against the new hours", async () => {
    const { branchId } = await setup([2, 2, 2]);
    const guest = okOf(await book(branchId)).reservation;
    const staff = okOf(await book(branchId)).reservation;
    const late = at("2026-12-18T21:00:00+08:00"); // 旧时间里可订，新时间（20:00 打烊）放不下
    const gate = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    // 和保存营业时间一样：拿着门店行的排他锁改时段，先不提交。
    const saving = db.transaction(async (tx) => {
      await tx.select().from(branches).where(eq(branches.id, branchId)).for("no key update");
      await replaceWeeklyHours(branchId, [{ ...FRIDAY, closesAt: "20:00" }], tx);
      held.resolve();
      await gate.promise;
    });
    await held.promise;
    const pending = Promise.all([
      book(branchId, { startAt: late }),
      changeTimeByGuest(guest.publicCode, late, { now: NOW }),
      changeReservationTime(branchId, staff.id, late, { now: NOW }),
    ]);
    await new Promise((r) => setTimeout(r, 300)); // 让三条都走到事务里等锁
    gate.resolve();
    await saving;
    const no = { ok: false, reason: "slot_unavailable" };
    expect(await pending).toEqual([no, no, no]);
  });
});

describe("createReservation: validation", () => {
  test("times that were never bookable come back as slot_unavailable, not slot_taken", async () => {
    const { branchId } = await setup([2, 4]);
    const cases: Record<string, Record<string, unknown>> = {
      "off the slot grid": { startAt: at("2026-12-18T19:10:00+08:00") },
      "before opening": { startAt: at("2026-12-18T17:00:00+08:00") },
      "would end after closing": { startAt: at("2026-12-18T21:30:00+08:00") },
      "closed day (Saturday)": { startAt: at("2026-12-19T19:00:00+08:00") },
      "party larger than any table": { partySize: 5 },
      "party over the rule maximum": { partySize: 11 },
    };
    for (const [name, over] of Object.entries(cases)) expect(await book(branchId, over), name).toEqual({ ok: false, reason: "slot_unavailable" });
  });

  test("in the past, too soon (min lead time) and too far ahead are unavailable", async () => {
    const { branchId } = await setup([2], { minLeadMinutes: 120, maxDaysAhead: 3 });
    expect(await createReservation(req(branchId), { now: at("2026-12-18T18:30:00+08:00") })).toEqual({ ok: false, reason: "slot_unavailable" }); // 提前量不够
    expect(await createReservation(req(branchId), { now: at("2026-12-18T20:00:00+08:00") })).toEqual({ ok: false, reason: "slot_unavailable" }); // 已过
    expect(await createReservation(req(branchId), { now: at("2026-12-10T12:00:00+08:00") })).toEqual({ ok: false, reason: "slot_unavailable" }); // 超过 3 天
    expect(okOf(await createReservation(req(branchId), { now: at("2026-12-17T12:00:00+08:00") })).reservation.id).toBeGreaterThan(0);
  });

  test("an inactive or unknown branch is unavailable", async () => {
    const { branchId } = await setup([2]);
    await setBranchActive(branchId, false);
    expect(await book(branchId)).toEqual({ ok: false, reason: "slot_unavailable" });
    expect(await book(2_000_000_000)).toEqual({ ok: false, reason: "slot_unavailable" });
  });

  test("malformed input throws ZodError and writes nothing", async () => {
    const { branchId } = await setup([2]);
    const bad: Record<string, unknown>[] = [
      { phone: "12" },
      { phone: "<script>alert(1)</script>" },
      { guestName: "   " },
      { guestName: "x".repeat(81) },
      { partySize: 0 },
      { partySize: 1.5 },
      { idempotencyKey: "short" },
      { idempotencyKey: "has spaces in it!" },
      { startAt: "tomorrow" },
      { startAt: "2026-12-18T19:00:00" }, // 没有时区，不接受
    ];
    for (const over of bad) await expect(book(branchId, over), JSON.stringify(over)).rejects.toBeInstanceOf(ZodError);
    expect(await db.select().from(reservations).where(eq(reservations.branchId, branchId))).toHaveLength(0);
  });

  test("accepts an ISO string with offset and a local 8-digit number", async () => {
    const { branchId } = await setup([2]);
    const r = okOf(await book(branchId, { startAt: "2026-12-18T11:00:00.000Z", phone: "9123 4567" }));
    expect(r.reservation).toMatchObject({ phone: "+6591234567" });
    expect(r.reservation.startAt).toEqual(SLOT);
  });
});

describe("createReservation: abuse limits", () => {
  test(`a phone number can hold at most ${LIMITS.perPhonePerDay} active reservations per branch per day; cancelled ones do not count`, async () => {
    const { branchId } = await setup([2, 2, 2, 2]);
    const phone = nextPhone();
    const slot = (h: string) => at(`2026-12-18T${h}:00+08:00`);
    okOf(await book(branchId, { phone, startAt: slot("18:00") }));
    okOf(await book(branchId, { phone, startAt: slot("19:00") }));
    expect(await book(branchId, { phone, startAt: slot("20:00") })).toEqual({ ok: false, reason: "phone_limit" });
    // 同一个号在别的门店不受影响（上限按门店算）
    const other = await setup([2]);
    okOf(await book(other.branchId, { phone, startAt: slot("19:00") }));

    await db.update(reservations).set({ status: "cancelled" }).where(eq(reservations.phone, phone));
    okOf(await book(branchId, { phone, startAt: slot("20:00") }));
  });

  test("the per-phone cap holds under concurrency (5 requests at once → exactly 2 succeed)", async () => {
    const { branchId } = await setup([2, 2, 2, 2]);
    const phone = nextPhone();
    const starts = ["18:00", "18:30", "19:00", "20:00", "21:00"].map((h) => at(`2026-12-18T${h}:00+08:00`));
    const results = await Promise.all(starts.map((startAt) => book(branchId, { phone, startAt })));
    expect(results.filter((r) => r.ok)).toHaveLength(LIMITS.perPhonePerDay);
    expect(results.filter((r) => !r.ok && r.reason === "phone_limit")).toHaveLength(starts.length - LIMITS.perPhonePerDay);
  });

  test(`a phone number can hold at most ${LIMITS.perPhoneUpcoming} upcoming reservations in total`, async () => {
    const { branchId } = await setup([2]);
    const phone = nextPhone();
    await db.insert(reservations).values(
      Array.from({ length: LIMITS.perPhoneUpcoming }, (_, i) => ({
        branchId,
        guestName: "Fixture",
        phone,
        partySize: 2,
        startAt: new Date(NOW.getTime() + (i + 2) * 86_400_000),
        endAt: new Date(NOW.getTime() + (i + 2) * 86_400_000 + 3_600_000),
        locale: "en",
        idempotencyKey: `fixture-${suffix}-${i}`,
      })),
    );
    expect(await book(branchId, { phone })).toEqual({ ok: false, reason: "phone_limit" });
  });

  test("rate limits by phone and by client key, with a retry-after; the window is per key", async () => {
    const { branchId } = await setup([2]);
    const unavailable = { startAt: at("2026-12-18T17:00:00+08:00") }; // 便宜的失败请求
    const phone = nextPhone();
    for (let i = 0; i < LIMITS.phoneAttempts; i++) expect(await book(branchId, { ...unavailable, phone })).toEqual({ ok: false, reason: "slot_unavailable" });
    const blocked = await book(branchId, { ...unavailable, phone });
    expect(blocked).toMatchObject({ ok: false, reason: "rate_limited" });
    expect(blocked.ok === false && blocked.reason === "rate_limited" && blocked.retryAfterSeconds).toBeGreaterThan(0);
    expect(await book(branchId, { ...unavailable, phone: nextPhone() })).toEqual({ ok: false, reason: "slot_unavailable" }); // 别的号码不受影响

    const ip = `ip-${suffix}-rl`;
    for (let i = 0; i < LIMITS.ipAttempts; i++) expect(await book(branchId, unavailable, { clientKey: ip })).toEqual({ ok: false, reason: "slot_unavailable" });
    expect(await book(branchId, unavailable, { clientKey: ip })).toMatchObject({ ok: false, reason: "rate_limited" });
    expect(await book(branchId, unavailable, { clientKey: `${ip}-other` })).toEqual({ ok: false, reason: "slot_unavailable" });
  });
});
