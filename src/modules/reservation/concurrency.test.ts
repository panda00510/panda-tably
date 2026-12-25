// 预订、占桌、开台、归档混在一起并发跑，查不变量：已确认的预订恰好占着一张在用、坐得下的桌；取消 / 未到的不占桌。
import { AsyncLocalStorage } from "node:async_hooks";
import { eq, inArray, like, or, sql } from "drizzle-orm";
import { afterAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { createArea, createTable, updateTable } from "@/modules/branch-tables";
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createBranch, replaceWeeklyHours, type WeeklyPeriod } from "@/modules/branches";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { notificationOutbox } from "@/modules/notifications/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { clearSession, closeSession, extendSession, moveSession, openTable, setTableActiveGuarded } from "@/modules/qr-ordering";
import { tableSessions } from "@/modules/qr-ordering/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createReservation, createReservationByStaff } from "./create";
import { changeTimeByGuest } from "./guest";
import {
  cancelReservation,
  changeReservationTable,
  changeReservationTime,
  markNoShow,
  seatReservation,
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
    await db.delete(reservations).where(inArray(reservations.branchId, branchIds));
    await db.delete(tableSessions).where(inArray(tableSessions.branchId, branchIds));
    const tables = await db.select({ id: diningTables.id }).from(diningTables).where(inArray(diningTables.branchId, branchIds));
    if (tables.length) await db.delete(tableBlocks).where(inArray(tableBlocks.tableId, tables.map((t) => t.id)));
    await db.delete(diningTables).where(inArray(diningTables.branchId, branchIds));
    for (const id of branchIds) await db.delete(branches).where(eq(branches.id, id));
  }
  await pool.end();
});

let counter = 0;
const base = 70_000_000 + Math.floor(Math.random() * 9_000_000);
const nextPhone = () => `+65${base + ++counter * 7}`;
const nextKey = () => `conc-${suffix}-${++counter}`;
const sg = (s: string) => new Date(`${s}:00+08:00`);

async function setup(hours: WeeklyPeriod[], capacities: number[], over: Partial<typeof DEFAULT_BOOKING_RULES> = {}) {
  const branch = await createBranch({ slug: `conc-${suffix}-${branchIds.length}`, name: { en: "Concurrency" } });
  branchIds.push(branch.id);
  await replaceWeeklyHours(branch.id, hours);
  await updateBookingRules(branch.id, { ...DEFAULT_BOOKING_RULES, turnoverMinutes: 0, durationMinutes: 60, minLeadMinutes: 0, ...over });
  const area = await createArea(branch.id, { name: { en: "Hall" } });
  const tables = [];
  for (const [i, capacityMax] of capacities.entries()) tables.push(await createTable(branch.id, { areaId: area.id, code: `T${i + 1}`, capacityMax }));
  return { branchId: branch.id, tables };
}

const input = (branchId: number, startAt: Date, over: Record<string, unknown> = {}) => ({
  branchId,
  startAt,
  partySize: 2,
  guestName: "Alex Tan",
  phone: nextPhone(),
  locale: "en",
  idempotencyKey: nextKey(),
  ...over,
});
describe("并发压测：订座 / 改约 / 代订 / 入座 / 换桌 / 延长 / 归档", () => {
  // 归档检查用数据库的 now()，所以这里用远期的周五。
  test("20 个操作一批 × 15 批：没有异常、没有漏占用、没有多占用", async () => {
    const HOURS = [{ weekday: 5, opensAt: "17:00", closesAt: "23:59" }];
    const { branchId, tables } = await setup(HOURS, [2, 2, 4, 4, 6], { turnoverMinutes: 10 });
    const early = sg("2027-12-17T12:00");
    const now = sg("2027-12-17T17:45");
    const times = ["18:00", "18:30", "19:00", "19:30", "20:00", "20:30"];
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const pick = <T,>(a: T[]) => a[rnd(a.length)]!;
    const errors: string[] = [];
    // 这些是业务上的正常拒绝（错误类没设 name，按消息认）。
    const expected = /is booked for that time|has a live session|have not ended|already in use|session \d+ is (closed|cleared|open)|not found|not usable/i;

    for (let round = 0; round < 15; round++) {
      const rows = await db.select().from(reservations).where(eq(reservations.branchId, branchId));
      const open = rows.filter((r) => r.status === "confirmed");
      const sessions = await db.select().from(tableSessions).where(eq(tableSessions.branchId, branchId));
      const live = sessions.filter((s) => s.status !== "cleared");
      const ops = Array.from({ length: 20 }, () => {
        const r = open.length ? pick(open) : undefined;
        const s = live.length ? pick(live) : undefined;
        const t = pick(tables).id;
        const at = sg(`2027-12-17T${pick(times)}`);
        const k = rnd(13);
        if (k <= 1 || !r) return () => createReservation(input(branchId, at, { partySize: 1 + rnd(4) }), { now: early });
        if (k === 2) return () => createReservationByStaff(input(branchId, at, { partySize: 1 + rnd(4) }), { now });
        if (k === 3) return () => changeTimeByGuest(r.publicCode, at, { now: early });
        if (k === 4) return () => changeReservationTime(branchId, r.id, at, { now });
        if (k === 5) return () => changeReservationTable(branchId, r.id, t);
        if (k === 6) return () => updateReservationDetails(branchId, r.id, { partySize: 1 + rnd(6), guestName: "Edit", phone: r.phone, note: "" });
        if (k === 7) return () => (rnd(2) ? cancelReservation(branchId, r.id, { now }) : markNoShow(branchId, r.id, { now: sg("2027-12-17T18:30") }));
        if (k === 8) return () => seatReservation(branchId, r.id, { now });
        if (k === 9) return () => openTable(branchId, { tableId: t, durationMinutes: 60 }, now);
        if (k === 10 && s) return () => (s.status === "open" ? (rnd(2) ? extendSession(branchId, s.id, now) : moveSession(branchId, s.id, t, now)) : clearSession(branchId, s.id, now));
        if (k === 11 && s) return () => closeSession(branchId, s.id, now);
        return () => setTableActiveGuarded(branchId, t, rnd(3) > 0);
      });
      const settled = await Promise.allSettled(ops.map((f) => f()));
      for (const x of settled) if (x.status === "rejected" && !expected.test(String(x.reason?.message))) errors.push(`${x.reason?.name}: ${x.reason?.message} ${x.reason?.cause?.message ?? ""}`);

      // 不变量
      const bad = await db.execute(sql`
        select r.id, r.status, r.party_size, count(b.id)::int as blocks,
               min(t.capacity_max) as cap, bool_and(t.is_active) as active, to_char(r.start_at,'HH24:MI') as rs, to_char(r.end_at,'HH24:MI') as re, to_char(min(lower(b.during)),'HH24:MI') as bs, to_char(max(upper(b.during)),'HH24:MI') as be,
               bool_and(lower(b.during) = r.start_at and upper(b.during) >= r.end_at and t.capacity_max >= r.party_size and t.is_active) as fits
        from reservations r
        left join table_blocks b on b.source = 'reservation' and b.ref_id = r.id and b.active
        left join dining_tables t on t.id = b.table_id
        where r.branch_id = ${branchId}
        group by r.id
        having (r.status = 'confirmed' and (count(b.id) <> 1 or not bool_and(lower(b.during) = r.start_at and upper(b.during) >= r.end_at and t.capacity_max >= r.party_size and t.is_active)))
            or (r.status in ('cancelled','no_show') and count(b.id) > 0)`);
      expect(bad.rows, `round ${round}`).toEqual([]);
    }
    expect([...new Set(errors)]).toEqual([]);
  }, 120_000);
});

// D45：改小容量和订座 / 改人数同时发生。改小的事务锁着桌台行时，让另一边跑到占桌那一步，再提交。
describe("改小桌台容量时有人正在订座", () => {
  const DAY = [{ weekday: 5, opensAt: "17:00", closesAt: "23:59" }];
  const at = sg("2027-12-17T19:00");
  const now = sg("2027-12-17T12:00");

  /** 在改小容量提交之前开跑 op：等到它跑完或卡在锁上（最多 500 毫秒）才放行提交。 */
  async function shrinkWhile<T>(branchId: number, table: { id: number; areaId: number; code: string }, capacityMax: number, op: () => Promise<T>) {
    let running!: Promise<T>;
    // op 是另一个请求：不能带着这边的事务上下文（test-tx-guard 按异步上下文认）。
    const outside = AsyncLocalStorage.snapshot();
    await updateTable(branchId, table.id, { areaId: table.areaId, code: table.code, capacityMax }, {
      beforeShrink: async () => {
        running = outside(op);
        await Promise.race([running, new Promise((r) => setTimeout(r, 500))]);
      },
    });
    return running;
  }

  const capacityOf = async (branchId: number) =>
    (
      await db.execute(sql`
        select r.party_size, t.code, t.capacity_max from reservations r
        join table_blocks b on b.source = 'reservation' and b.ref_id = r.id and b.active
        join dining_tables t on t.id = b.table_id where r.branch_id = ${branchId}`)
    ).rows as { party_size: number; code: string; capacity_max: number }[];

  test("新订座不会占到刚改小、坐不下的桌", async () => {
    const { branchId, tables } = await setup(DAY, [6, 8]);
    const r = await shrinkWhile(branchId, tables[0]!, 2, () => createReservation(input(branchId, at, { partySize: 5 }), { now }));
    expect(r.ok).toBe(true);
    expect(await capacityOf(branchId)).toEqual([{ party_size: 5, code: "T2", capacity_max: 8 }]);
  });

  test("改人数留在原桌时，也按改小后的容量算", async () => {
    const { branchId, tables } = await setup(DAY, [6, 8]);
    const made = await createReservation(input(branchId, at, { partySize: 2 }), { now });
    if (!made.ok) throw new Error(made.reason);
    const phone = made.reservation.phone;
    const r = await shrinkWhile(branchId, tables[0]!, 4, () => updateReservationDetails(branchId, made.reservation.id, { partySize: 5, guestName: "Alex Tan", phone, note: "" }));
    expect(r.ok).toBe(true);
    expect(await capacityOf(branchId)).toEqual([{ party_size: 5, code: "T2", capacity_max: 8 }]);
  });
});
