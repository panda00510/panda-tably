import { readdirSync, readFileSync } from "node:fs";
import { eq, inArray, like, or, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createArea, createTable } from "@/modules/branch-tables";
import { createBranch, replaceWeeklyHours } from "@/modules/branches";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createCategory, createItem } from "@/modules/hq-menu";
import { menuCategories, menuItems } from "@/modules/hq-menu/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { getMemberByPhone } from "@/modules/members";
import { members } from "@/modules/members/schema"; // eslint-disable-line no-restricted-imports -- 测试清理与回填对照
import { notificationOutbox } from "@/modules/notifications/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { calculateBill, DEFAULT_TAX_RULES, markBillPaid, seedDefaultTaxRules } from "@/modules/billing";
import { bills } from "@/modules/billing/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { addCartLine, closeSession, submitCart } from "@/modules/qr-ordering";
import { orderBatches, tableSessions } from "@/modules/qr-ordering/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createReservation, createReservationByStaff, type CreateReservationResult } from "./create";
import { getMemberHistory, getReservationStatsByPhones } from "./member-history";
import { cancelReservation, completeReservationForSession, markNoShow, seatReservation, updateReservationDetails, type ManageResult } from "./manage";
import { DEFAULT_BOOKING_RULES } from "./rules";
import { reservations } from "./schema";
import { updateBookingRules } from "./service";

const suffix = Math.random().toString(36).slice(2, 8);
const branchIds: number[] = [];
const phones: string[] = [];
let categoryId = 0;
let tea = 0; // 2.00
let rice = 0; // 6.80

beforeAll(async () => {
  categoryId = (await createCategory({ name: { en: `Member test ${suffix}` } })).id;
  tea = (await createItem({ categoryId, name: { en: "Tea" }, priceCents: 200 })).id;
  rice = (await createItem({ categoryId, name: { en: "Rice" }, priceCents: 680 })).id;
});

afterAll(async () => {
  if (branchIds.length) {
    const resv = await db.select({ id: reservations.id }).from(reservations).where(inArray(reservations.branchId, branchIds));
    if (resv.length) await db.delete(notificationOutbox).where(or(...resv.map((r) => like(notificationOutbox.dedupeKey, `reservation:${r.id}:%`))));
    await db.delete(reservations).where(inArray(reservations.branchId, branchIds)); // 先于会话：reservations.session_id 外键 restrict
    await db.delete(bills).where(inArray(bills.branchId, branchIds)); // 账单先于会话：bills.session_id 外键 restrict
    await db.delete(orderBatches).where(inArray(orderBatches.branchId, branchIds));
    await db.delete(tableSessions).where(inArray(tableSessions.branchId, branchIds));
    const tables = await db.select({ id: diningTables.id }).from(diningTables).where(inArray(diningTables.branchId, branchIds));
    if (tables.length) await db.delete(tableBlocks).where(inArray(tableBlocks.tableId, tables.map((t) => t.id)));
    await db.delete(diningTables).where(inArray(diningTables.branchId, branchIds));
    await db.delete(branches).where(inArray(branches.id, branchIds));
  }
  if (phones.length) await db.delete(members).where(inArray(members.phone, phones));
  await db.delete(menuItems).where(eq(menuItems.categoryId, categoryId));
  await db.delete(menuCategories).where(eq(menuCategories.id, categoryId));
  await pool.end();
});

const NOW = new Date("2026-12-14T12:00:00+08:00"); // 周一；2026-12-18 是周五
const FRIDAY = { weekday: 5, opensAt: "18:00", closesAt: "22:00" };
const at = (hhmm: string, date = "2026-12-18") => new Date(`${date}T${hhmm}:00+08:00`);

const base = 83_000_000 + Math.floor(Math.random() * 900_000);
let counter = 0;
const nextPhone = () => {
  const p = `+65${base + ++counter * 7}`;
  phones.push(p);
  return p;
};
const nextKey = () => `key-${suffix}-${++counter}`;

async function setup(capacities: number[] = [2, 4]) {
  const branch = await createBranch({ slug: `mem-${suffix}-${branchIds.length}`, name: { en: "Member test", zh: "会员测试" } });
  branchIds.push(branch.id);
  await replaceWeeklyHours(branch.id, [FRIDAY]);
  await updateBookingRules(branch.id, { ...DEFAULT_BOOKING_RULES, turnoverMinutes: 0, durationMinutes: 60, minLeadMinutes: 0 });
  const area = await createArea(branch.id, { name: { en: "Hall" } });
  for (const [i, capacityMax] of capacities.entries()) await createTable(branch.id, { areaId: area.id, code: `T${i + 1}`, capacityMax });
  return branch.id;
}
const attempt = (branchId: number, hhmm: string, over: Record<string, unknown> = {}) =>
  createReservation({ branchId, startAt: at(hhmm), partySize: 2, guestName: "Alex Tan", phone: nextPhone(), locale: "en", idempotencyKey: nextKey(), ...over }, { now: NOW });
const book = async (branchId: number, hhmm: string, over: Record<string, unknown> = {}) => {
  const r: CreateReservationResult = await attempt(branchId, hhmm, over);
  if (!r.ok) throw new Error(`expected ok, got ${r.reason}`);
  return r.reservation;
};
const ok = (r: ManageResult) => {
  if (!r.ok) throw new Error(`expected ok, got ${r.reason}`);
  return r.reservation;
};
const memberRows = (phone: string) => db.select().from(members).where(eq(members.phone, phone));

describe("createReservation upserts the member in the same transaction", () => {
  test("the first booking creates the member; a later online one reuses it, keeping the name and taking the newest locale", async () => {
    const branchId = await setup();
    const phone = nextPhone();
    await book(branchId, "18:00", { phone, guestName: "Alex Tan", locale: "en" });
    const first = (await getMemberByPhone(phone))!;
    expect(first).toMatchObject({ name: "Alex Tan", locale: "en" });

    await book(branchId, "20:00", { phone, guestName: "陈小明", locale: "zh" });
    const rows = await memberRows(phone);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: first.id, name: "Alex Tan", locale: "zh" });
    expect(rows[0]!.firstSeenAt.getTime()).toBe(first.firstSeenAt.getTime());
    expect(rows[0]!.lastSeenAt.getTime()).toBeGreaterThan(first.lastSeenAt.getTime());
  });

  test("two bookings with the same phone at the same moment produce one member", async () => {
    const branchId = await setup([2, 2, 2, 2]); // 每轮在 18:00 和 20:00 各占一张桌，4 轮要 4 张
    for (let round = 0; round < 4; round++) {
      const phone = nextPhone();
      const results = await Promise.all([attempt(branchId, "18:00", { phone, guestName: "Left" }), attempt(branchId, "20:00", { phone, guestName: "Right" })]);
      expect(results.map((r) => r.ok)).toEqual([true, true]);
      expect(await memberRows(phone)).toHaveLength(1);
    }
  });

  test("six simultaneous bookings from one phone: the per-day limit lets two through, and there is still one member", async () => {
    const branchId = await setup([2, 2, 2, 2, 2, 2]);
    const phone = nextPhone();
    const times = ["18:00", "18:30", "19:00", "19:30", "20:00", "20:30"];
    const results = await Promise.all(times.map((t, i) => attempt(branchId, t, { phone, guestName: `Guest ${i}` })));
    expect(results.filter((r) => r.ok)).toHaveLength(2);
    expect(results.filter((r) => !r.ok && r.reason === "phone_limit")).toHaveLength(4);
    expect(await memberRows(phone)).toHaveLength(1);
  });

  test("a booking that is refused leaves no member and does not touch an existing one", async () => {
    const branchId = await setup([2]);
    await book(branchId, "19:00"); // 唯一的桌被占了
    const loser = nextPhone();
    const lost = await attempt(branchId, "19:00", { phone: loser, guestName: "Too Late" });
    expect(lost).toMatchObject({ ok: false, reason: "slot_taken" });
    expect(await memberRows(loser)).toEqual([]); // 事务回滚，会员也不留

    const bad = nextPhone();
    expect(await attempt(branchId, "03:00", { phone: bad })).toMatchObject({ ok: false, reason: "slot_unavailable" });
    expect(await memberRows(bad)).toEqual([]);

    // 被每日上限拒绝的第三次什么也不改
    const b2 = await setup();
    const phone = nextPhone();
    await book(b2, "18:00", { phone, guestName: "First" });
    await book(b2, "19:30", { phone, guestName: "Second" });
    const before = (await getMemberByPhone(phone))!;
    expect(await attempt(b2, "21:00", { phone, guestName: "Third", locale: "zh" })).toMatchObject({ ok: false, reason: "phone_limit" });
    expect(await getMemberByPhone(phone)).toEqual(before);
  });

  test("an online booking never renames an existing member; a staff booking or edit does", async () => {
    const branchId = await setup();
    const phone = nextPhone();
    await book(branchId, "18:00", { phone, guestName: "Owner" });

    // 别人拿这个号码在网上订座：预订记他填的名字，会员名不动，语种照常更新
    const other = await book(branchId, "19:30", { phone, guestName: "Impostor", locale: "zh" });
    expect(other.guestName).toBe("Impostor");
    expect(await getMemberByPhone(phone)).toMatchObject({ name: "Owner", locale: "zh" });

    const staffInput = { branchId, startAt: at("21:00"), partySize: 2, guestName: "Staff Typed", phone, locale: "en", idempotencyKey: nextKey() };
    const byStaff = await createReservationByStaff(staffInput, { now: NOW });
    if (!byStaff.ok) throw new Error(byStaff.reason);
    expect((await getMemberByPhone(phone))?.name).toBe("Staff Typed");

    ok(await updateReservationDetails(branchId, byStaff.reservation.id, { guestName: "Staff Fixed", phone, partySize: 2, note: null }));
    expect((await getMemberByPhone(phone))?.name).toBe("Staff Fixed");
  });

  test("an idempotent replay does not create or change anything", async () => {
    const branchId = await setup();
    const phone = nextPhone();
    const input = { branchId, startAt: at("18:00"), partySize: 2, guestName: "Alex", phone, locale: "en", idempotencyKey: nextKey() };
    await createReservation(input, { now: NOW });
    const before = (await getMemberByPhone(phone))!;
    const again = await createReservation(input, { now: NOW });
    expect(again).toMatchObject({ ok: true, replayed: true });
    const after = (await memberRows(phone))[0]!;
    expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime());
  });
});

describe("getReservationStatsByPhones / getMemberHistory", () => {
  test("counts arrivals, no-shows, cancellations and upcoming across branches, and shows what was actually paid (not what was ordered)", async () => {
    const a = await setup();
    const b = await setup();
    await seedDefaultTaxRules(a);
    const phone = nextPhone();
    const stranger = nextPhone();

    const aDone = await book(a, "18:00", { phone, guestName: "Pat" });
    const aNoShow = await book(a, "19:30", { phone });
    const bSeated = await book(b, "18:00", { phone });
    const bCancelled = await book(b, "20:00", { phone });
    ok(await cancelReservation(b, bCancelled.id, { now: NOW }));
    const bUpcoming = await book(b, "21:00", { phone });
    await book(a, "18:00", { phone: stranger }); // 别人的预订不能混进来

    // A 店：入座 → 点两批 → 关台 → 已完成；另一单未到店
    const seatedA = ok(await seatReservation(a, aDone.id, { now: at("18:00") }));
    const sessionA = seatedA.sessionId!;
    let cart = await addCartLine(sessionA, { itemId: tea, quantity: 2, clientKey: nextKey() });
    await submitCart(sessionA, { expectedVersion: cart.version, idempotencyKey: nextKey() });
    cart = await addCartLine(sessionA, { itemId: rice, clientKey: nextKey() });
    await submitCart(sessionA, { expectedVersion: cart.version, idempotencyKey: nextKey() });
    const paid = await markBillPaid(a, sessionA, { method: "cash" }, at("19:00")); // 实收 = 账单合计（含服务费和消费税）
    if (!paid.ok) throw new Error("expected paid");
    await completeReservationForSession(a, sessionA);
    ok(await markNoShow(a, aNoShow.id, { now: at("20:00") }));
    // B 店：入座、点了 3 杯茶（点单 $6.00），免单关台——点过单但没有已付账单，实收为空
    const sessionB = ok(await seatReservation(b, bSeated.id, { now: at("18:00") })).sessionId!;
    const cartB = await addCartLine(sessionB, { itemId: tea, quantity: 3, clientKey: nextKey() });
    await submitCart(sessionB, { expectedVersion: cartB.version, idempotencyKey: nextKey() });
    await closeSession(b, sessionB, at("19:00"));

    const stats = (await getReservationStatsByPhones([phone, stranger, "+6500000000"], NOW)).get(phone)!;
    expect(stats).toMatchObject({ bookings: 5, arrivals: 2, noShows: 1, cancelled: 1, upcoming: 1, branchesVisited: 2 });
    expect(stats.lastVisitAt?.getTime()).toBe(at("18:00").getTime());
    const all = await getReservationStatsByPhones([phone, stranger, "+6500000000"], NOW);
    expect(all.get(stranger)).toMatchObject({ bookings: 1, arrivals: 0, upcoming: 1 });
    expect(all.get("+6500000000")).toMatchObject({ bookings: 0, arrivals: 0, lastVisitAt: null }); // 没有预订也有一项
    expect((await getReservationStatsByPhones([])).size).toBe(0);
    // upcoming 看的是传入的「现在」
    expect((await getReservationStatsByPhones([phone], at("23:00"))).get(phone)?.upcoming).toBe(0);

    const history = await getMemberHistory(phone, { now: NOW });
    expect(history.stats).toEqual(stats);
    expect(history.hasMore).toBe(false);
    // 新的在前；同一开始时间按 id 倒序
    expect(history.visits.map((v) => v.id)).toEqual([bUpcoming.id, bCancelled.id, aNoShow.id, bSeated.id, aDone.id]);
    const byId = new Map(history.visits.map((v) => [v.id, v]));
    const billed = calculateBill(2 * 200 + 680, DEFAULT_TAX_RULES.dine_in).totalCents;
    expect(billed).toBeGreaterThan(1080); // 实收含服务费和消费税，比点单金额大
    expect(byId.get(aDone.id)).toMatchObject({ branchId: a, status: "completed", partySize: 2, paidCents: billed });
    expect(byId.get(bSeated.id)).toMatchObject({ branchId: b, status: "seated", paidCents: null }); // 点了单但没有已付账单：不算实收
    expect(byId.get(bCancelled.id)).toMatchObject({ status: "cancelled", paidCents: null }); // 没入座，没有会话
    expect(byId.get(aNoShow.id)).toMatchObject({ status: "no_show", paidCents: null });
    expect(history.paidCents).toBe(billed);
  });

  test("limits the list, says there is more, and an unknown phone has an empty history", async () => {
    const branchId = await setup([2, 2, 2]);
    const phone = nextPhone();
    await book(branchId, "18:00", { phone });
    await book(branchId, "20:00", { phone });
    const h = await getMemberHistory(phone, { limit: 1, now: NOW });
    expect(h.visits).toHaveLength(1);
    expect(h.hasMore).toBe(true);
    expect(h.stats.bookings).toBe(2); // 统计不受列表条数限制
    expect(h.visits[0]!.startAt.getTime()).toBe(at("20:00").getTime());

    expect(await getMemberHistory("+6500000001", { now: NOW })).toMatchObject({ visits: [], hasMore: false, paidCents: 0, stats: { bookings: 0 } });
  });
});

describe("migration backfill", () => {
  test("backfilling existing reservations gives the same members the live upsert did (and a second run adds nothing)", async () => {
    const branchId = await setup([2, 2, 2]);
    const p1 = nextPhone();
    const p2 = nextPhone();
    await book(branchId, "18:00", { phone: p1, guestName: "Old Name", locale: "en" });
    await new Promise((r) => setTimeout(r, 15)); // created_at 要有先后
    // 员工订的：实时 upsert 才会换成新姓名（回填脚本取最近一次预订的）
    const second = await createReservationByStaff({ branchId, startAt: at("20:00"), partySize: 2, guestName: "陈小明", phone: p1, locale: "zh", idempotencyKey: nextKey() }, { now: NOW });
    expect(second.ok).toBe(true);
    await book(branchId, "18:30", { phone: p2, guestName: "Solo", locale: "en" });

    const live = new Map((await db.select().from(members).where(inArray(members.phone, [p1, p2]))).map((m) => [m.phone, m]));
    expect(live.size).toBe(2);

    const dir = new URL("../../../drizzle/", import.meta.url);
    const file = readdirSync(dir).find((f) => f.endsWith("_members.sql"))!;
    const backfill = readFileSync(new URL(file, dir), "utf8").split("--> statement-breakpoint").pop()!;
    expect(backfill).toContain("INSERT INTO \"members\"");

    class Rollback extends Error {}
    let backfilled: (typeof members.$inferSelect)[] = [];
    await expect(
      db.transaction(async (tx) => {
        await tx.delete(members).where(inArray(members.phone, [p1, p2])); // 假装这些预订是会员模块之前就存在的
        await tx.execute(sql.raw(backfill));
        backfilled = await tx.select().from(members).where(inArray(members.phone, [p1, p2]));
        await tx.execute(sql.raw(backfill)); // 再跑一遍：ON CONFLICT DO NOTHING
        expect(await tx.select().from(members).where(inArray(members.phone, [p1, p2]))).toHaveLength(2);
        throw new Rollback(); // 不动共享测试库：回滚，保留实时 upsert 建出来的行
      }),
    ).rejects.toBeInstanceOf(Rollback);

    expect(backfilled).toHaveLength(2);
    for (const m of backfilled) {
      const l = live.get(m.phone)!;
      expect({ name: m.name, locale: m.locale, first: m.firstSeenAt.getTime(), last: m.lastSeenAt.getTime() }).toEqual({
        name: l.name,
        locale: l.locale,
        first: l.firstSeenAt.getTime(),
        last: l.lastSeenAt.getTime(),
      });
    }
    expect(backfilled.find((m) => m.phone === p1)).toMatchObject({ name: "陈小明", locale: "zh" }); // 最近一次预订的姓名
    expect(await memberRows(p1)).toHaveLength(1); // 回滚后实时行还在
  });
});
