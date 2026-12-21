import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { db, pool } from "@/lib/db";
import { bills } from "@/modules/billing/schema"; // eslint-disable-line no-restricted-imports -- 测试造账单 / 清理数据
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试造 / 清门店数据
import { diningTables } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { tableSessions } from "@/modules/qr-ordering/schema"; // eslint-disable-line no-restricted-imports -- 测试造会话 / 清理数据
import { reservations, type ReservationStatus } from "@/modules/reservation/schema"; // eslint-disable-line no-restricted-imports -- 测试造预订 / 清理数据
import { createArea, createTable } from "@/modules/branch-tables";

// 数据层自己也查一次总部权限：登录态用假的（角色可切换），其余全走真实 service 和数据库。
const staffNow = vi.hoisted(() => ({ role: "hq_admin" as "hq_admin" | "branch_manager" | "branch_staff" }));
vi.mock("@/modules/auth", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/modules/auth")>();
  return {
    ...original,
    requireRole: vi.fn(async (min: "branch_staff" | "branch_manager" | "hq_admin") => {
      const staff = { id: 1, name: "T", role: staffNow.role, branchId: null };
      if (!original.hasRole(staff, min)) throw new Error("FORBIDDEN");
      return staff;
    }),
  };
});
const { getDashboard } = await import("./dashboard");
const { resolveRange } = await import("./range");

const suffix = Math.random().toString(36).slice(2, 8);
const branchIds: number[] = [];
let n = 0;

afterAll(async () => {
  if (branchIds.length) {
    await db.delete(bills).where(inArray(bills.branchId, branchIds));
    await db.delete(reservations).where(inArray(reservations.branchId, branchIds));
    await db.delete(tableSessions).where(inArray(tableSessions.branchId, branchIds));
    await db.delete(diningTables).where(inArray(diningTables.branchId, branchIds));
    await db.delete(branches).where(inArray(branches.id, branchIds));
  }
  await pool.end();
});

type Branch = { id: number; tableIds: number[] };
async function newBranch(timezone: string, tables: number): Promise<Branch> {
  const [b] = await db.insert(branches).values({ slug: `dsh-${suffix}-${branchIds.length}`, name: { en: `Dash ${timezone}` }, timezone }).returning();
  branchIds.push(b!.id);
  const area = await createArea(b!.id, { name: { en: "Hall" } });
  const tableIds = [];
  for (let i = 0; i < tables; i++) tableIds.push((await createTable(b!.id, { areaId: area.id, code: `T${i + 1}`, capacityMax: 4 })).id);
  return { id: b!.id, tableIds };
}

/** 一桌已清台的客人 + 同一时刻付清的账单。小计按默认堂食规则算 SC 10%、GST 9%（含 SC）。 */
async function paidTable(b: Branch, at: string, partySize: number | null, subtotal: number) {
  const opened = new Date(at);
  const [s] = await db
    .insert(tableSessions)
    .values({ branchId: b.id, tableId: b.tableIds[n++ % b.tableIds.length]!, status: "cleared", partySize, openedAt: opened, closedAt: opened, clearedAt: opened })
    .returning();
  const sc = Math.round(subtotal * 0.1);
  const gst = Math.round((subtotal + sc) * 0.09);
  await db.insert(bills).values({
    branchId: b.id, sessionId: s!.id, orderType: "dine_in", tableCode: "T", status: "paid", lines: [], subtotalCents: subtotal,
    charges: [{ name: "Service Charge", rateBp: 1000, baseCents: subtotal, amountCents: sc }, { name: "GST", rateBp: 900, baseCents: subtotal + sc, amountCents: gst }],
    totalCents: subtotal + sc + gst, paymentMethod: "card", paidAt: opened,
  });
}
const book = (b: Branch, at: string, status: ReservationStatus, partySize: number) =>
  db.insert(reservations).values({
    branchId: b.id, guestName: "Dash Guest", phone: "+6580000001", partySize, startAt: new Date(at), endAt: new Date(new Date(at).getTime() + 5_400_000),
    status, locale: "en", idempotencyKey: `dsh-${suffix}-${n++}`,
  });

let sg: Branch;
let tokyo: Branch;
let quiet: Branch;
const NOW = new Date("2026-12-17T14:00:00Z");

beforeAll(async () => {
  sg = await newBranch("Asia/Singapore", 4);
  tokyo = await newBranch("Asia/Tokyo", 2);
  quiet = await newBranch("Asia/Singapore", 3); // 这个范围内什么都没发生的门店
  // 新加坡
  await paidTable(sg, "2026-12-16T15:59:59Z", 3, 3_000); // 12-16 最后一秒
  await paidTable(sg, "2026-12-16T16:00:00Z", 2, 10_000); // 12-17 第一秒
  await paidTable(sg, "2026-12-17T10:00:00Z", 4, 5_000);
  await book(sg, "2026-12-17T04:00:00Z", "completed", 2);
  await book(sg, "2026-12-17T05:00:00Z", "completed", 4);
  await book(sg, "2026-12-17T06:00:00Z", "no_show", 2);
  await book(sg, "2026-12-17T07:00:00Z", "cancelled", 6);
  // 东京：同一个瞬间 15:30Z 在东京是 12-17 00:30，在新加坡是 12-16 23:30
  await paidTable(tokyo, "2026-12-16T15:30:00Z", 3, 6_000);
  await book(tokyo, "2026-12-16T15:30:00Z", "no_show", 2);
});

const range = (from: string, to: string) => resolveRange({ range: "custom", from, to }, "2026-12-17");
const row = async (r: ReturnType<typeof range>, b: Branch) => (await getDashboard(r, "en", NOW)).branches.find((x) => x.branch.id === b.id)!;

describe("getDashboard: two branches in different time zones", () => {
  test("12-17 only: Singapore starts at its own midnight, Tokyo at its own", async () => {
    const r = range("2026-12-17", "2026-12-17");
    const a = await row(r, sg);
    expect(a.metrics).toMatchObject({
      revenueCents: 11_990 + 5_995, subtotalCents: 15_000, paidBills: 2,
      sessions: 2, covers: 6, bookings: 4, arrivals: 2, noShows: 1, cancelled: 1,
      noShowRate: 1 / 3, cancelRate: 0.25, spendPerCoverCents: Math.round(17_985 / 6),
    });
    expect(Object.fromEntries(a.metrics.charges.map((c) => [c.name, c.amountCents]))).toEqual({ "Service Charge": 1_500, GST: 1_485 });
    expect(a).toMatchObject({ tables: 4, tradingDays: 1 });
    expect(a.metrics.turnover).toBe(2 / 4); // 2 个开台 ÷（4 张桌 × 1 个有开台的日子）

    const t = await row(r, tokyo);
    expect(t.metrics).toMatchObject({ revenueCents: 7_194, sessions: 1, covers: 3, bookings: 1, noShows: 1, noShowRate: 1, turnover: 1 / 2, spendPerCoverCents: Math.round(7_194 / 3) });
  });

  test("the same calendar range for 12-16: Singapore picks up its last second, Tokyo has nothing yet", async () => {
    const r = range("2026-12-16", "2026-12-16");
    expect((await row(r, sg)).metrics).toMatchObject({ revenueCents: 3_000 + 300 + 297, sessions: 1, covers: 3 });
    expect((await row(r, tokyo)).metrics).toMatchObject({ revenueCents: 0, sessions: 0, bookings: 0, turnover: null, noShowRate: null });
  });

  test("a branch with no activity is still listed, with null rates", async () => {
    const q = await row(range("2026-12-16", "2026-12-18"), quiet);
    expect(q).toMatchObject({ tables: 3, tradingDays: 0 });
    expect(q.metrics).toMatchObject({ revenueCents: 0, bookings: 0, turnover: null, noShowRate: null, cancelRate: null, spendPerCoverCents: null });
  });

  test("a multi-day range: the daily series has one zero-filled point per calendar day and adds up to the branch figures", async () => {
    const r = range("2026-12-15", "2026-12-18");
    const d = await getDashboard(r, "en", NOW);
    expect(d.daily.map((p) => p.day)).toEqual(["2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18"]);
    const mine = [sg, tokyo, quiet].map((b) => d.branches.find((x) => x.branch.id === b.id)!);
    expect(mine.reduce((s, b) => s + b.metrics.revenueCents, 0)).toBe(3_597 + 11_990 + 5_995 + 7_194);
    // 品牌合计 = 看板上所有门店之和（测试库里可能还有别的测试留下的门店，所以不和上面的三家比）
    expect(d.total.revenueCents).toBe(d.branches.reduce((s, b) => s + b.metrics.revenueCents, 0));
    expect(d.daily.reduce((s, p) => s + p.revenueCents, 0)).toBe(d.total.revenueCents);
    expect(d.daily[1]!.revenueCents).toBeGreaterThanOrEqual(3_597); // 12-16：新加坡的最后一秒
    // 按门店的每日点：各自时区的日历日，和门店合计一致
    const days = (b: Branch) => d.branchDaily.find((x) => x.branchId === b.id)!.points.map((p) => p.revenueCents);
    expect(days(sg)).toEqual([0, 3_597, 17_985, 0]);
    expect(days(tokyo)).toEqual([0, 0, 7_194, 0]);
    expect(days(quiet)).toEqual([0, 0, 0, 0]);
    expect(d.branchDaily.map((x) => x.branchId)).toEqual(d.branches.map((x) => x.branch.id));
  });

  test("an overdue confirmed booking is reported, so a low no-show rate is not trusted blindly", async () => {
    const b = await newBranch("Asia/Singapore", 1);
    await book(b, "2026-12-17T01:00:00Z", "confirmed", 2); // NOW 是 14:00Z，已经过了开始时间
    await book(b, "2026-12-17T15:00:00Z", "confirmed", 2); // 还没到（新加坡 12-17 23:00）
    const m = (await row(range("2026-12-17", "2026-12-17"), b)).metrics;
    expect(m).toMatchObject({ bookings: 2, overdue: 1, noShowRate: null });
  });
});

describe("getDashboard: access", () => {
  test("only hq_admin can load it; branch roles are rejected before any data is read", async () => {
    const r = range("2026-12-17", "2026-12-17");
    staffNow.role = "branch_manager";
    await expect(getDashboard(r, "en", NOW)).rejects.toThrow("FORBIDDEN");
    staffNow.role = "branch_staff";
    await expect(getDashboard(r, "en", NOW)).rejects.toThrow("FORBIDDEN");
    staffNow.role = "hq_admin";
    await expect(getDashboard(r, "en", NOW)).resolves.toMatchObject({ range: { from: "2026-12-17" } });
  });
});
