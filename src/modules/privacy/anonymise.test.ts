import { and, eq, inArray, like, or, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { ANONYMISED_NAME, anonymisedPhone } from "@/lib/anonymised";
import { db, pool } from "@/lib/db";
import { windowFor } from "@/lib/stats-window";
import { staffSessions, staffUsers } from "@/modules/auth/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createStaff } from "@/modules/auth";
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createArea, createTable } from "@/modules/branch-tables";
import { createBranch, replaceWeeklyHours } from "@/modules/branches";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { addCartLine, closeSession, submitCart } from "@/modules/qr-ordering";
import { orderBatches, tableSessions } from "@/modules/qr-ordering/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createCategory, createItem } from "@/modules/hq-menu";
import { menuCategories, menuItems } from "@/modules/hq-menu/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { getRevenueByBranchDay, markBillPaid, seedDefaultTaxRules } from "@/modules/billing";
import { bills } from "@/modules/billing/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { getMember, getMemberByPhone, listMembers, maskPhone } from "@/modules/members";
import { members } from "@/modules/members/schema"; // eslint-disable-line no-restricted-imports -- 测试清理与断言
import { notificationOutbox } from "@/modules/notifications/schema"; // eslint-disable-line no-restricted-imports -- 测试清理与断言
import {
  addToWaitlist,
  getWaitlist,
  cancelReservation,
  changeReservationTime,
  completeReservationForSession,
  createReservation,
  DEFAULT_BOOKING_RULES,
  getBookingStatsByBranchDay,
  getMemberHistory,
  getReservationStatsByPhones,
  updateReservationDetails,
  markNoShow,
  seatReservation,
  updateBookingRules,
  type ManageResult,
} from "@/modules/reservation";
import { reservations } from "@/modules/reservation/schema"; // eslint-disable-line no-restricted-imports -- 测试清理与断言
import { anonymiseMemberData } from "./anonymise";
import { auditLog } from "./schema";

const suffix = Math.random().toString(36).slice(2, 8);
const PASSWORD = "a-long-test-password";
const branchIds: number[] = [];
const phones: string[] = [];
const memberIds: number[] = [];
const staffIds: number[] = [];
let categoryId = 0;
let tea = 0;
let admin = 0;

const PAT = `Pat${suffix}`; // 个人姓名：带随机后缀，别的测试文件的数据不会误报
const NOW = new Date("2026-12-14T12:00:00+08:00"); // 周一；2026-12-18 是周五
const FRIDAY = { weekday: 5, opensAt: "18:00", closesAt: "22:00" };
const at = (hhmm: string, date = "2026-12-18") => new Date(`${date}T${hhmm}:00+08:00`);
const base = 84_000_000 + Math.floor(Math.random() * 900_000);
let counter = 0;
const nextPhone = () => {
  const p = `+65${base + ++counter * 7}`;
  phones.push(p);
  return p;
};
const nextKey = () => `key-${suffix}-${++counter}`;
const ok = (r: ManageResult) => {
  if (!r.ok) throw new Error(`expected ok, got ${r.reason}`);
  return r.reservation;
};

async function person(name: string, role: "hq_admin" | "branch_manager", branchId: number | null = null) {
  const s = await createStaff({ email: `${name}-${suffix}@privacy.test`, name, password: PASSWORD, role, branchId });
  staffIds.push(s.id);
  return s.id;
}

async function setup(capacities: number[] = [2, 2, 2, 2]) {
  const branch = await createBranch({ slug: `prv-${suffix}-${branchIds.length}`, name: { en: "Privacy test" } });
  branchIds.push(branch.id);
  await replaceWeeklyHours(branch.id, [FRIDAY]);
  await updateBookingRules(branch.id, { ...DEFAULT_BOOKING_RULES, turnoverMinutes: 0, durationMinutes: 60, minLeadMinutes: 0 });
  const area = await createArea(branch.id, { name: { en: "Hall" } });
  for (const [i, capacityMax] of capacities.entries()) await createTable(branch.id, { areaId: area.id, code: `T${i + 1}`, capacityMax });
  await seedDefaultTaxRules(branch.id);
  return branch.id;
}

const book = async (branchId: number, hhmm: string, over: Record<string, unknown> = {}) => {
  const phone = (over.phone as string | undefined) ?? nextPhone();
  const r = await createReservation(
    { branchId, startAt: at(hhmm), partySize: 2, guestName: "Alex Tan", phone, locale: "en", idempotencyKey: nextKey(), note: "no peanuts", ...over },
    { now: NOW, staff: true }, // 员工口径：不受「同号每天 2 单」防刷上限限制，这里要给同一个人造多单
  );
  if (!r.ok) throw new Error(`expected ok, got ${r.reason}`);
  const m = await getMemberByPhone(phone);
  if (m) memberIds.push(m.id);
  return r.reservation;
};

const rowsOf = (phone: string) => db.select().from(reservations).where(eq(reservations.phone, phone));
const outboxOf = (recipient: string) => db.select().from(notificationOutbox).where(eq(notificationOutbox.recipient, recipient));
const auditFor = (memberId: number) => db.select().from(auditLog).where(and(eq(auditLog.action, "member.anonymise"), eq(auditLog.targetId, memberId)));
const anon = (memberId: number, opts: { now?: Date } = { now: NOW }, actor = admin) => anonymiseMemberData(actor, memberId, opts);

beforeAll(async () => {
  categoryId = (await createCategory({ name: { en: `Privacy test ${suffix}` } })).id;
  tea = (await createItem({ categoryId, name: { en: "Tea" }, priceCents: 200 })).id;
  admin = await person("admin", "hq_admin");
});

afterAll(async () => {
  if (staffIds.length) {
    await db.delete(auditLog).where(inArray(auditLog.actorStaffId, staffIds));
    await db.delete(staffSessions).where(inArray(staffSessions.staffId, staffIds));
    await db.delete(staffUsers).where(inArray(staffUsers.id, staffIds));
  }
  if (branchIds.length) {
    const resv = await db.select({ id: reservations.id }).from(reservations).where(inArray(reservations.branchId, branchIds));
    if (resv.length) await db.delete(notificationOutbox).where(or(...resv.map((r) => like(notificationOutbox.dedupeKey, `reservation:${r.id}:%`))));
    await db.delete(reservations).where(inArray(reservations.branchId, branchIds));
    await db.delete(bills).where(inArray(bills.branchId, branchIds));
    await db.delete(orderBatches).where(inArray(orderBatches.branchId, branchIds));
    await db.delete(tableSessions).where(inArray(tableSessions.branchId, branchIds));
    const tables = await db.select({ id: diningTables.id }).from(diningTables).where(inArray(diningTables.branchId, branchIds));
    if (tables.length) await db.delete(tableBlocks).where(inArray(tableBlocks.tableId, tables.map((t) => t.id)));
    await db.delete(diningTables).where(inArray(diningTables.branchId, branchIds));
    await db.delete(branches).where(inArray(branches.id, branchIds));
  }
  if (memberIds.length) {
    await db.delete(auditLog).where(and(eq(auditLog.targetType, "member"), inArray(auditLog.targetId, memberIds)));
    await db.delete(members).where(inArray(members.id, memberIds));
  }
  if (phones.length) await db.delete(members).where(inArray(members.phone, phones));
  await db.delete(menuItems).where(eq(menuItems.categoryId, categoryId));
  await db.delete(menuCategories).where(eq(menuCategories.id, categoryId));
  await pool.end();
});

describe("anonymiseMemberData", () => {
  test("scrubs the member, reservations and outbox; keeps counts, times, statuses and money; writes an audit row without personal data", async () => {
    const branchId = await setup();
    await createReservationNoise(branchId);
    const phone = nextPhone();
    const stranger = nextPhone();

    const paidRes = await book(branchId, "18:00", { phone, guestName: PAT });
    const noShow = await book(branchId, "19:00", { phone, guestName: PAT });
    const cancelled = await book(branchId, "20:00", { phone, guestName: PAT });
    const strangerRes = await book(branchId, "18:00", { phone: stranger, guestName: "Sam Ng" });
    const member = (await getMemberByPhone(phone))!;
    const strangerMember = (await getMemberByPhone(stranger))!;

    // 入座 → 点单 → 付款 → 完成；一单未到店；一单取消（取消通知还在待发）
    const sessionId = ok(await seatReservation(branchId, paidRes.id, { now: at("18:00") })).sessionId!;
    const cart = await addCartLine(sessionId, { itemId: tea, quantity: 3, clientKey: nextKey() });
    await submitCart(sessionId, { expectedVersion: cart.version, idempotencyKey: nextKey() });
    const paid = await markBillPaid(branchId, sessionId, { method: "cash" }, at("19:00"));
    if (!paid.ok) throw new Error("expected paid");
    await completeReservationForSession(branchId, sessionId);
    ok(await markNoShow(branchId, noShow.id, { now: at("20:00") }));
    ok(await cancelReservation(branchId, cancelled.id, { now: NOW }));
    // 一条已发出的通知，错误信息里恰好带着号码（某些适配器会这样）
    await db
      .update(notificationOutbox)
      .set({ status: "sent", lastError: `earlier failure for ${phone}`, providerMessageId: `wamid.${suffix}`, attempts: 2 })
      .where(and(eq(notificationOutbox.recipient, phone), eq(notificationOutbox.dedupeKey, `reservation:${paidRes.id}:confirmed`)));
    const pendingBefore = (await outboxOf(phone)).filter((r) => r.status === "pending").length;
    expect(pendingBefore).toBeGreaterThan(0);

    const windows = [windowFor(branchId, "Asia/Singapore", "2026-12-14", "2026-12-20")];
    const statsBefore = (await getReservationStatsByPhones([phone], NOW)).get(phone)!;
    const dayBefore = await getBookingStatsByBranchDay(windows, NOW);
    const revenueBefore = await getRevenueByBranchDay(windows);
    const reservationsBefore = await rowsOf(phone);
    expect(revenueBefore.length).toBeGreaterThan(0);

    const result = await anon(member.id);
    expect(result).toEqual({ ok: true, already: false, reservations: 3, notifications: (await outboxOf(anonymisedPhone(member.id))).length });

    // 会员
    const after = (await getMember(member.id))!;
    expect(after).toMatchObject({ name: ANONYMISED_NAME, phone: anonymisedPhone(member.id), locale: member.locale });
    expect(after.anonymisedAt).toBeInstanceOf(Date);
    expect(after.firstSeenAt.getTime()).toBe(member.firstSeenAt.getTime());
    expect(await getMemberByPhone(phone)).toBeNull();

    // 预订：个人信息没了，其余原样
    const tomb = anonymisedPhone(member.id);
    const reservationsAfter = await rowsOf(tomb);
    expect(await rowsOf(phone)).toHaveLength(0);
    expect(reservationsAfter).toHaveLength(3);
    for (const r of reservationsAfter) expect(r).toMatchObject({ guestName: ANONYMISED_NAME, phone: tomb, note: null });
    const keep = (r: (typeof reservationsBefore)[number]) => ({ id: r.id, branchId: r.branchId, partySize: r.partySize, startAt: r.startAt, endAt: r.endAt, status: r.status, sessionId: r.sessionId, publicCode: r.publicCode });
    expect(reservationsAfter.map(keep).sort((a, b) => a.id - b.id)).toEqual(reservationsBefore.map(keep).sort((a, b) => a.id - b.id));

    // 发件箱：收件人、姓名没了；没发出去的不会再发；已发出的状态和回执保留，错误信息里的号码被抹掉
    const outbox = await outboxOf(tomb);
    expect(outbox.length).toBeGreaterThanOrEqual(4);
    expect(await outboxOf(phone)).toHaveLength(0);
    for (const row of outbox) expect((row.params as { guestName?: string }).guestName).toBe(ANONYMISED_NAME);
    expect(outbox.filter((r) => r.status === "pending")).toHaveLength(0);
    const sentRow = outbox.find((r) => r.dedupeKey === `reservation:${paidRes.id}:confirmed`)!;
    // 渠道消息编号换成哈希（原编号里带号码，M29）
    expect(sentRow).toMatchObject({ status: "sent", attempts: 2, providerMessageId: expect.stringMatching(/^sha256:[0-9a-f]{64}$/) });
    expect(sentRow.lastError).not.toContain(phone.slice(3));
    expect(outbox.filter((r) => r.status === "dead").every((r) => r.lastError === "recipient anonymised before delivery")).toBe(true);
    expect(outbox.filter((r) => r.status === "dead")).toHaveLength(pendingBefore);

    // 别人的数据不动
    expect(await getMemberByPhone(stranger)).toMatchObject({ id: strangerMember.id, name: "Sam Ng" });
    expect((await rowsOf(stranger))[0]).toMatchObject({ id: strangerRes.id, guestName: "Sam Ng", phone: stranger, note: "no peanuts" });
    expect((await outboxOf(stranger))[0]).toMatchObject({ status: "pending" });

    // 统计、看板、账单不变；会员历史还对得上
    expect({ ...(await getReservationStatsByPhones([tomb], NOW)).get(tomb), phone: phone }).toEqual(statsBefore); // 统计里带着号码列：匿名化后是墓碑号，其余数字一致
    expect(await getBookingStatsByBranchDay(windows, NOW)).toEqual(dayBefore);
    expect(await getRevenueByBranchDay(windows)).toEqual(revenueBefore);
    const history = await getMemberHistory(tomb, { now: NOW });
    expect(history.visits).toHaveLength(3);
    expect(history.paidCents).toBeGreaterThan(0);

    // 审计：谁、什么、对谁；没有个人信息
    const audit = await auditFor(member.id);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorStaffId: admin, action: "member.anonymise", targetType: "member", targetId: member.id, meta: { reservations: 3, notifications: result.ok ? result.notifications : -1 } });
    const dump = JSON.stringify(audit);
    expect(dump).not.toContain(phone);
    expect(dump).not.toContain(phone.slice(3));
    expect(dump).not.toContain(PAT);

    // 整个品牌里：这个人的号码和名字在三张表里再也找不到
    const leaks = await db.execute<{ t: string }>(sql`
      SELECT 'members' AS t FROM members WHERE phone = ${phone} OR name LIKE ${`%${PAT}%`}
      UNION ALL SELECT 'reservations' FROM reservations WHERE phone = ${phone} OR guest_name LIKE ${`%${PAT}%`}
      UNION ALL SELECT 'outbox' FROM notification_outbox WHERE recipient = ${phone} OR params::text LIKE ${`%${PAT}%`} OR last_error LIKE ${`%${phone.slice(3)}%`}`);
    expect(leaks.rows).toEqual([]);
  });

  test("also scrubs a waitlist entry that still holds the number", async () => {
    const branchId = await setup();
    const phone = nextPhone();
    const booked = await createReservation(
      { branchId, startAt: at("19:00"), partySize: 2, guestName: `${PAT} waiting`, phone, locale: "en", idempotencyKey: nextKey() },
      { now: NOW },
    );
    if (!booked.ok) throw new Error(booked.reason);
    ok(await cancelReservation(branchId, booked.reservation.id, { now: NOW }));
    const member = (await getMemberByPhone(phone))!;
    memberIds.push(member.id);
    // 日期放到很久以后：waitlist.test.ts 的全店清理（清到 2026-12-19）和它同时跑，会把更早的行标成已离开。
    const later = new Date("2030-01-07T12:00:00+08:00");
    await addToWaitlist(branchId, { name: `${PAT} waiting`, partySize: 2, phone, note: "", key: nextKey() }, { now: later });
    await anon(member.id);
    expect((await getWaitlist(branchId, later)).entries).toMatchObject([{ name: ANONYMISED_NAME, phone: null, status: "waiting" }]);
    expect((await auditFor(member.id))[0]!.meta).toMatchObject({ waitlist: 1 });
  });

  test("is idempotent: a second call changes nothing and writes no second audit row", async () => {
    const branchId = await setup();
    const phone = nextPhone();
    await book(branchId, "18:00", { phone });
    const member = (await getMemberByPhone(phone))!;
    ok(await cancelReservation(branchId, (await rowsOf(phone))[0]!.id, { now: NOW }));
    expect(await anon(member.id)).toMatchObject({ ok: true, already: false });
    const snapshot = JSON.stringify([await getMember(member.id), await rowsOf(anonymisedPhone(member.id)), await outboxOf(anonymisedPhone(member.id))]);

    expect(await anon(member.id)).toEqual({ ok: true, already: true, reservations: 0, notifications: 0 });
    expect(JSON.stringify([await getMember(member.id), await rowsOf(anonymisedPhone(member.id)), await outboxOf(anonymisedPhone(member.id))])).toBe(snapshot);
    expect(await auditFor(member.id)).toHaveLength(1);
  });

  test("refuses while live bookings exist (and changes nothing); a stale unconfirmed past booking does not block", async () => {
    const branchId = await setup();
    const phone = nextPhone();
    const future = await book(branchId, "18:00", { phone });
    const seated = await book(branchId, "20:00", { phone });
    const member = (await getMemberByPhone(phone))!;
    ok(await seatReservation(branchId, seated.id, { now: at("20:00") }));

    // now = 预订当晚 18:30：18:00–19:00 的那条还在进行中，20:00 的是正在用餐（seated）
    const blocked = await anon(member.id, { now: at("18:30") });
    expect(blocked).toEqual({ ok: false, error: "live_bookings", live: 2 });
    expect(await getMember(member.id)).toMatchObject({ phone, name: "Alex Tan", anonymisedAt: null });
    expect((await rowsOf(phone)).every((r) => r.guestName === "Alex Tan" && r.note === "no peanuts")).toBe(true);
    expect((await outboxOf(phone)).every((r) => r.status === "pending")).toBe(true);
    expect(await auditFor(member.id)).toHaveLength(0);

    // 取消未来的那条，用餐那条做完 → 可以了
    ok(await cancelReservation(branchId, future.id, { now: NOW }));
    expect(await anon(member.id, { now: at("20:30") })).toEqual({ ok: false, error: "live_bookings", live: 1 });
    await closeSessionOf(branchId, seated.id);
    expect(await anon(member.id, { now: at("21:30") })).toMatchObject({ ok: true, already: false, reservations: 2 });

    // 已确认、早就过了结束时间（没人标未到店）：不算进行中，照常清理
    const stalePhone = nextPhone();
    await book(branchId, "18:00", { phone: stalePhone });
    const staleMember = (await getMemberByPhone(stalePhone))!;
    expect(await anon(staleMember.id, { now: at("23:00") })).toMatchObject({ ok: true, already: false, reservations: 1 });
    expect((await rowsOf(anonymisedPhone(staleMember.id)))[0]).toMatchObject({ status: "confirmed", guestName: ANONYMISED_NAME });
  });

  test("a later booking with the same real number creates a brand new member and never links to the anonymised one", async () => {
    const branchId = await setup();
    const phone = nextPhone();
    await book(branchId, "18:00", { phone, guestName: "Old Name" });
    const old = (await getMemberByPhone(phone))!;
    ok(await cancelReservation(branchId, (await rowsOf(phone))[0]!.id, { now: NOW }));
    expect(await anon(old.id)).toMatchObject({ ok: true, already: false });

    const fresh = await book(branchId, "20:00", { phone, guestName: "New Name" });
    const created = (await getMemberByPhone(phone))!;
    expect(created.id).not.toBe(old.id);
    expect(created).toMatchObject({ name: "New Name", anonymisedAt: null });
    expect(await getMember(old.id)).toMatchObject({ name: ANONYMISED_NAME, phone: anonymisedPhone(old.id) }); // 旧会员没被复活、没被改名
    // 新会员的历史只有新预订
    expect((await getMemberHistory(phone, { now: NOW })).visits.map((v) => v.id)).toEqual([fresh.id]);
    expect((await rowsOf(anonymisedPhone(old.id))).every((r) => r.guestName === ANONYMISED_NAME)).toBe(true);
  });

  test("only an active head-office admin may do it; unknown, invalid and missing targets are rejected", async () => {
    const branchId = await setup();
    const phone = nextPhone();
    await book(branchId, "18:00", { phone });
    const member = (await getMemberByPhone(phone))!;
    ok(await cancelReservation(branchId, (await rowsOf(phone))[0]!.id, { now: NOW }));
    const manager = await person("manager", "branch_manager", branchId);
    const retired = await person("retired", "hq_admin");
    await db.update(staffUsers).set({ isActive: false }).where(eq(staffUsers.id, retired));

    for (const actor of [manager, retired, 0, 999_999_999]) expect(await anon(member.id, { now: NOW }, actor)).toEqual({ ok: false, error: "forbidden" });
    expect(await getMember(member.id)).toMatchObject({ phone, anonymisedAt: null });
    expect(await auditFor(member.id)).toHaveLength(0);

    for (const bad of [999_999_999, 0, -3, 1.5, "7", null, undefined]) expect(await anonymiseMemberData(admin, bad, { now: NOW })).toEqual({ ok: false, error: "not_found" });
  });

  test("an anonymised member is not found by phone search, shows a dash instead of a number, and can still be found by its placeholder name", async () => {
    // 墓碑号里的数字不能被手机号搜索命中：给这个会员一个至少 9 位的 id（显式指定，不碰序列）
    const id = 1_900_000_000 + Math.floor(Math.random() * 90_000_000);
    const phone = nextPhone();
    await db.execute(sql`INSERT INTO members (id, phone, name, locale) OVERRIDING SYSTEM VALUE VALUES (${id}, ${phone}, ${`Seek ${suffix}`}, 'en')`);
    memberIds.push(id);
    const digits = String(id).slice(0, 8);
    expect((await listMembers({ query: phone.slice(3) })).rows.map((m) => m.id)).toContain(id); // 匿名化前按号码能找到

    expect(await anon(id)).toMatchObject({ ok: true, already: false, reservations: 0 });
    expect((await listMembers({ query: phone.slice(3) })).rows.map((m) => m.id)).not.toContain(id);
    expect((await listMembers({ query: digits })).rows.map((m) => m.id)).not.toContain(id); // 墓碑号 anon:<id> 里的数字
    expect((await listMembers({ query: ANONYMISED_NAME })).rows.map((m) => m.id)).toContain(id);
    expect(maskPhone(anonymisedPhone(id))).toBe("—");
  });

  test("anonymising races with a new booking from the same number: either the booking is refused as live, or it lands on a fresh member — never on the anonymised one", async () => {
    const branchId = await setup([2, 2, 2, 2, 2, 2]);
    for (let round = 0; round < 6; round++) {
      const phone = nextPhone();
      await book(branchId, "18:00", { phone, guestName: "Racer" });
      const old = (await getMemberByPhone(phone))!;
      ok(await cancelReservation(branchId, (await rowsOf(phone))[0]!.id, { now: NOW }));

      const [result, booked] = await Promise.all([
        anon(old.id),
        createReservation({ branchId, startAt: at("20:00"), partySize: 2, guestName: "Racer 2", phone, locale: "en", idempotencyKey: nextKey() }, { now: NOW }),
      ]);
      expect(booked.ok).toBe(true);
      const now = (await getMemberByPhone(phone))!;
      if (result.ok) {
        // 匿名化先到：订座之后用真实号码建了新会员，旧会员已匿名
        expect(now.id).not.toBe(old.id);
        expect(now.anonymisedAt).toBeNull();
        expect(await getMember(old.id)).toMatchObject({ phone: anonymisedPhone(old.id), name: ANONYMISED_NAME });
        expect((await rowsOf(phone)).map((r) => r.guestName)).toEqual(["Racer 2"]); // 真实号码下只剩新预订，旧预订已清理
      } else {
        // 订座先到：它是进行中的预订，匿名化被拒，什么都没动
        expect(result).toMatchObject({ ok: false, error: "live_bookings" });
        expect(now).toMatchObject({ id: old.id, anonymisedAt: null });
        expect((await rowsOf(phone)).map((r) => r.guestName).sort()).toEqual(["Racer", "Racer 2"]);
      }
      memberIds.push(now.id);
      // 不变量：任何真实号码的预订，都对得上一个没匿名化的会员
      expect((await getMember(now.id))!.anonymisedAt).toBeNull();
    }
  });

  test("anonymising waits for an in-flight booking transaction for the same number (shared phone lock) and then sees its booking as live", async () => {
    const branchId = await setup();
    const phone = nextPhone();
    await book(branchId, "18:00", { phone, guestName: "Waiter" });
    const member = (await getMemberByPhone(phone))!;
    ok(await cancelReservation(branchId, (await rowsOf(phone))[0]!.id, { now: NOW }));

    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const holding = new Promise<void>((resolve) => (locked = resolve));
    // 模拟一个订座事务：先取和订座同一把手机号锁，写一条新预订，晚一点才提交
    const inflight = db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`reservation-phone:${phone}`}, 0))`);
      locked();
      await gate;
      await tx.insert(reservations).values({ branchId, guestName: "Late booker", phone, partySize: 2, startAt: at("20:00"), endAt: at("21:00"), locale: "en", idempotencyKey: nextKey() });
    });
    await holding;

    let settled = false;
    const waiting = anon(member.id).then((r) => ((settled = true), r));
    await new Promise((r) => setTimeout(r, 300));
    expect(settled).toBe(false); // 在等手机号锁，没有抢在订座前面把号码清掉
    release();
    await inflight;
    expect(await waiting).toEqual({ ok: false, error: "live_bookings", live: 1 });
    expect(await getMember(member.id)).toMatchObject({ phone, name: "Waiter", anonymisedAt: null });
    expect((await rowsOf(phone)).map((r) => r.guestName).sort()).toEqual(["Late booker", "Waiter"]);
  });

  test("editing a live booking onto a member's phone waits on the shared phone lock with anonymisation", async () => {
    const branchId = await setup();
    const targetPhone = nextPhone();
    const otherPhone = nextPhone();
    await book(branchId, "18:00", { phone: targetPhone, guestName: "Target" });
    ok(await cancelReservation(branchId, (await rowsOf(targetPhone))[0]!.id, { now: NOW }));
    const live = await book(branchId, "20:00", { phone: otherPhone, guestName: "Live Guest" });

    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const holding = new Promise<void>((resolve) => (locked = resolve));
    const inflight = db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`reservation-phone:${targetPhone}`}, 0))`);
      locked();
      await gate;
    });
    await holding;

    let edited = false;
    const edit = updateReservationDetails(branchId, live.id, { partySize: 2, guestName: "Live Guest", phone: targetPhone, note: "" }).then((r) => {
      edited = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 200));
    expect(edited).toBe(false); // 改号在等手机号锁，不会插进匿名化的检查和清理之间
    release();
    await inflight;
    expect((await edit).ok).toBe(true);

    // 并发跑真实匿名化 vs 改号：要么匿名化被 live_bookings 拒绝（原会员保留），要么匿名化先完、改号之后建出全新活跃会员。
    const targetPhone2 = nextPhone();
    const otherPhone2 = nextPhone();
    await book(branchId, "18:00", { phone: targetPhone2, guestName: "Target 2" });
    const member2 = (await getMemberByPhone(targetPhone2))!;
    ok(await cancelReservation(branchId, (await rowsOf(targetPhone2))[0]!.id, { now: NOW }));
    const live2 = await book(branchId, "20:00", { phone: otherPhone2, guestName: "Live Guest 2" });
    const [anonRes, editRes] = await Promise.all([
      anon(member2.id),
      updateReservationDetails(branchId, live2.id, { partySize: 2, guestName: "Live Guest 2", phone: targetPhone2, note: "" }),
    ]);
    expect(editRes.ok).toBe(true);
    const activeMember = await getMemberByPhone(targetPhone2);
    expect(activeMember).not.toBeNull();
    expect(activeMember!.anonymisedAt).toBeNull();
    if (anonRes.ok) {
      expect(activeMember!.id).not.toBe(member2.id); // 匿名化先提交：改号建了新会员
    } else {
      expect(anonRes).toEqual({ ok: false, error: "live_bookings", live: 1 });
      expect(activeMember!.id).toBe(member2.id);
    }
  });

  test("two simultaneous anonymisations: one does the work, the other sees it done; one audit row", async () => {
    const branchId = await setup();
    const phone = nextPhone();
    await book(branchId, "18:00", { phone });
    const member = (await getMemberByPhone(phone))!;
    ok(await cancelReservation(branchId, (await rowsOf(phone))[0]!.id, { now: NOW }));

    const results = await Promise.all([anon(member.id), anon(member.id), anon(member.id)]);
    expect(results.every((r) => r.ok)).toBe(true);
    expect(results.filter((r) => r.ok && !r.already)).toHaveLength(1);
    expect(await auditFor(member.id)).toHaveLength(1);
    expect(await getMember(member.id)).toMatchObject({ name: ANONYMISED_NAME, phone: anonymisedPhone(member.id) });
  });

  // M24：匿名化之后（或同时）还有人改这条预订。18:00 那条没人标未到店，23:00 起不算进行中。
  const stale = async () => {
    const branchId = await setup();
    const phone = nextPhone();
    const booking = await book(branchId, "18:00", { phone });
    const member = (await getMemberByPhone(phone))!;
    return { branchId, phone, booking, member };
  };
  const later = { now: at("23:00") };
  const nextFriday = at("18:00", "2026-12-25");

  test("an edit panel opened before anonymisation cannot write the name back", async () => {
    const { branchId, booking, member } = await stale();
    const opened = { partySize: 2, guestName: booking.guestName, phone: booking.phone, note: booking.note ?? "" };
    expect(await anon(member.id, later)).toMatchObject({ ok: true });
    // 只改备注（原来会写进已匿名的预订），再试改姓名（原来撞数据库约束、整个报错）
    expect(await updateReservationDetails(branchId, booking.id, { ...opened, note: `${PAT} allergy`, opened })).toMatchObject({ ok: false, reason: "bad_state" });
    expect(await updateReservationDetails(branchId, booking.id, { ...opened, guestName: `${PAT} again`, opened })).toMatchObject({ ok: false, reason: "bad_state" });
    expect(await getMember(member.id)).toMatchObject({ name: ANONYMISED_NAME });
    expect((await rowsOf(anonymisedPhone(member.id)))[0]).toMatchObject({ guestName: ANONYMISED_NAME, note: null });
  });

  test("an anonymised booking cannot be rescheduled (no message queued to a tombstone)", async () => {
    const { branchId, booking, member } = await stale();
    expect(await anon(member.id, later)).toMatchObject({ ok: true });
    const queued = (await outboxOf(anonymisedPhone(member.id))).length;
    expect(await changeReservationTime(branchId, booking.id, nextFriday, later)).toMatchObject({ ok: false, reason: "bad_state" });
    expect(await outboxOf(anonymisedPhone(member.id))).toHaveLength(queued);
  });

  test("a reschedule already in flight: anonymisation waits for it and then sees a live booking", async () => {
    const { branchId, phone, booking, member } = await stale();
    const pause = () => new Promise((r) => setTimeout(r, 300));
    const client = await pool.connect();
    try {
      await client.query("begin");
      await client.query("select 1 from reservations where id = $1 for update", [booking.id]); // 让改时间停在行锁上
      const moving = changeReservationTime(branchId, booking.id, nextFriday, later);
      await pause();
      const anonymising = anon(member.id, later);
      await pause();
      await client.query("commit");
      expect(await moving).toMatchObject({ ok: true });
      expect(await anonymising).toEqual({ ok: false, error: "live_bookings", live: 1 });
      expect((await rowsOf(phone))[0]).toMatchObject({ guestName: "Alex Tan" });
    } finally {
      client.release();
    }
  });

  test("a queued second anonymisation changes nothing, even for a walk-in that registered with the same number in between", async () => {
    const { branchId, phone, member } = await stale();
    const pause = () => new Promise((r) => setTimeout(r, 300));
    const takeLock = "select pg_advisory_xact_lock(hashtextextended('reservation-phone:' || $1, 0))";
    const holder = await pool.connect();
    const between = await pool.connect();
    try {
      // 手机号锁按排队先后放行：第一次匿名化 → between → 第二次匿名化（第二次读到会员时第一次还没做完）
      await holder.query("begin");
      await holder.query(takeLock, [phone]);
      const first = anon(member.id, later);
      await pause();
      await between.query("begin");
      const myTurn = between.query(takeLock, [phone]);
      await pause();
      const second = anon(member.id, later);
      await pause();
      await holder.query("commit");
      await myTurn;
      expect(await addToWaitlist(branchId, { name: "Walk In", partySize: 2, phone, note: "", key: nextKey() }, { now: NOW })).toEqual({ ok: true });
      await between.query("commit");
      expect(await first).toMatchObject({ ok: true, already: false });
      expect(await second).toMatchObject({ ok: true, already: true });
      expect((await getWaitlist(branchId, NOW)).entries).toMatchObject([{ name: "Walk In", phone }]);
    } finally {
      holder.release();
      between.release();
    }
  });

  test("the database refuses a real-looking phone on an anonymised member and a tombstone on a normal one", async () => {
    const branchId = await setup();
    const phone = nextPhone();
    await book(branchId, "18:00", { phone });
    const member = (await getMemberByPhone(phone))!;
    await expect(db.update(members).set({ phone: "anon:1" }).where(eq(members.id, member.id))).rejects.toThrow();
    await expect(db.update(members).set({ anonymisedAt: new Date() }).where(eq(members.id, member.id))).rejects.toThrow();
  });
});

/** 在同一个品牌里放一点别的预订，证明清理只动这个号码。 */
async function createReservationNoise(branchId: number) {
  await book(branchId, "21:00", { phone: nextPhone(), guestName: "Noise" });
}

/** 关掉预订所挂的桌台会话（用餐结束）。 */
async function closeSessionOf(branchId: number, reservationId: number) {
  const [r] = await db.select({ sessionId: reservations.sessionId }).from(reservations).where(eq(reservations.id, reservationId));
  await closeSession(branchId, r!.sessionId!, at("21:00"));
  await completeReservationForSession(branchId, r!.sessionId!);
}
