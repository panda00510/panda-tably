import { describe, expect, test } from "vitest";
import { buildDashboard, type BranchRef, type Raw } from "./compose";
import { resolveRange } from "./range";

const range = resolveRange({ range: "custom", from: "2026-12-16", to: "2026-12-18" }, "2026-12-18");
const A: BranchRef = { id: 1, name: "A", timeZone: "Asia/Singapore", isActive: true };
const B: BranchRef = { id: 2, name: "B", timeZone: "Asia/Tokyo", isActive: true };
const none = (): Raw => ({ revenue: [], charges: [], bookings: [], sessions: [], tables: new Map() });
const booking = (branchId: number, day: string, over: Partial<Raw["bookings"][number]> = {}) => ({
  branchId, day, bookings: 0, arrivals: 0, noShows: 0, cancelled: 0, bookedCovers: 0, arrivedCovers: 0, overdue: 0, ...over,
});
const sess = (branchId: number, day: string, over: Partial<Raw["sessions"][number]> = {}) => ({
  branchId, day, sessions: 0, covers: 0, noParty: 0, settledCovers: 0, settledNoParty: 0, ...over,
});

describe("buildDashboard", () => {
  test("a brand with no activity: every branch is listed with zeros, rates are null (not NaN / 0%), days are zero-filled", () => {
    const d = buildDashboard(range, [A, B], none());
    expect(d.branches.map((b) => b.branch.id)).toEqual([1, 2]);
    expect(d.total).toMatchObject({ revenueCents: 0, bookings: 0, noShowRate: null, cancelRate: null, turnover: null, spendPerCoverCents: null });
    expect(d.daily.map((p) => p.day)).toEqual(["2026-12-16", "2026-12-17", "2026-12-18"]);
    expect(d.daily.every((p) => p.revenueCents === 0 && p.bookings === 0)).toBe(true);
  });

  test("no-show rate counts only decided bookings: cancelled and still-pending ones are not in the denominator", () => {
    const raw = none();
    raw.bookings = [booking(1, "2026-12-17", { bookings: 10, arrivals: 6, noShows: 2, cancelled: 1, overdue: 1 })];
    const m = buildDashboard(range, [A], raw).total;
    expect(m.noShowRate).toBeCloseTo(2 / 8); // 不是 2/10，也不是 2/9
    expect(m.cancelRate).toBeCloseTo(1 / 10);
    expect(m.overdue).toBe(1);
  });

  test("turnover = seatings ÷ (tables × days with at least one seating), per branch; the brand figure weights by table-days", () => {
    const raw = none();
    raw.tables = new Map([[1, 10], [2, 5]]);
    raw.sessions = [
      sess(1, "2026-12-16", { sessions: 20 }),
      sess(1, "2026-12-17", { sessions: 30 }), // 12-18 没开台：不算营业日
      sess(2, "2026-12-17", { sessions: 5 }),
    ];
    const d = buildDashboard(range, [A, B], raw);
    expect(d.branches[0]).toMatchObject({ tables: 10, tradingDays: 2, metrics: { tableDays: 20, turnover: 50 / 20 } });
    expect(d.branches[1]).toMatchObject({ tables: 5, tradingDays: 1, metrics: { turnover: 1 } });
    expect(d.total.turnover).toBeCloseTo(55 / 25); // 加权，不是 2.5 和 1 的平均
  });

  test("a branch without any active table has no turnover even if it had seatings (archived since)", () => {
    const raw = none();
    raw.sessions = [sess(1, "2026-12-17", { sessions: 4 })];
    expect(buildDashboard(range, [A], raw).branches[0]!.metrics.turnover).toBeNull();
  });

  test("average spend per cover needs party size on every settled session; one gap hides it", () => {
    const raw = none();
    raw.revenue = [{ branchId: 1, day: "2026-12-17", bills: 3, subtotalCents: 20_000, totalCents: 23_980 }];
    raw.sessions = [sess(1, "2026-12-17", { sessions: 3, covers: 8, settledCovers: 8 })];
    expect(buildDashboard(range, [A], raw).total.spendPerCoverCents).toBe(2998); // 23980 / 8 = 2997.5 → 四舍五入
    raw.sessions = [sess(1, "2026-12-17", { sessions: 4, covers: 8, noParty: 1, settledCovers: 8, settledNoParty: 1 })];
    expect(buildDashboard(range, [A], raw).total.spendPerCoverCents).toBeNull();
    // 没填人数的会话还在用餐中，不影响已结束的那些
    raw.sessions = [sess(1, "2026-12-17", { sessions: 4, covers: 8, noParty: 1, settledCovers: 8, settledNoParty: 0 })];
    expect(buildDashboard(range, [A], raw).total.spendPerCoverCents).toBe(2998);
  });

  test("the brand total adds the branches; charges merge by name; daily points add across branches by calendar day", () => {
    const raw = none();
    raw.revenue = [
      { branchId: 1, day: "2026-12-17", bills: 1, subtotalCents: 1000, totalCents: 1199 },
      { branchId: 2, day: "2026-12-17", bills: 2, subtotalCents: 3000, totalCents: 3597 },
      { branchId: 2, day: "2026-12-18", bills: 1, subtotalCents: 500, totalCents: 599 },
    ];
    raw.charges = [
      { branchId: 1, name: "Service Charge", amountCents: 100 },
      { branchId: 1, name: "GST", amountCents: 99 },
      { branchId: 2, name: "Service Charge", amountCents: 300 },
      { branchId: 2, name: "GST", amountCents: 297 },
    ];
    raw.bookings = [booking(1, "2026-12-17", { bookings: 2 }), booking(2, "2026-12-17", { bookings: 3 })];
    const d = buildDashboard(range, [A, B], raw);
    expect(d.total).toMatchObject({ revenueCents: 1199 + 3597 + 599, subtotalCents: 4500, paidBills: 4, bookings: 5, chargesCents: 5395 - 4500 });
    expect(d.total.charges).toEqual([{ name: "Service Charge", amountCents: 400 }, { name: "GST", amountCents: 396 }]);
    expect(d.daily.map((p) => [p.day, p.revenueCents, p.bookings])).toEqual([["2026-12-16", 0, 0], ["2026-12-17", 4796, 5], ["2026-12-18", 599, 0]]);
    // 品牌合计 = 各店之和
    expect(d.total.revenueCents).toBe(d.branches.reduce((s, b) => s + b.metrics.revenueCents, 0));
  });

  test("rows outside the range or for unknown branches are ignored rather than silently added", () => {
    const raw = none();
    raw.revenue = [
      { branchId: 1, day: "2026-12-15", bills: 1, subtotalCents: 100, totalCents: 119 }, // 范围前一天
      { branchId: 99, day: "2026-12-17", bills: 1, subtotalCents: 100, totalCents: 119 }, // 不认识的门店
    ];
    expect(buildDashboard(range, [A], raw).total.revenueCents).toBe(0);
  });

  test("per-branch daily points: zero-filled and aligned with the brand days, a quiet branch is all zeros, and the branches add up to the brand day", () => {
    const raw = none();
    raw.revenue = [
      { branchId: 1, day: "2026-12-17", bills: 1, subtotalCents: 1000, totalCents: 1199 },
      { branchId: 2, day: "2026-12-17", bills: 2, subtotalCents: 3000, totalCents: 3597 },
    ];
    raw.bookings = [booking(1, "2026-12-16", { bookings: 2 })];
    raw.sessions = [sess(2, "2026-12-18", { sessions: 3, covers: 9 })];
    const quiet: BranchRef = { id: 3, name: "C", timeZone: "Asia/Singapore", isActive: false };
    const d = buildDashboard(range, [A, B, quiet], raw);
    expect(d.branchDaily.map((b) => b.branchId)).toEqual([1, 2, 3]);
    for (const b of d.branchDaily) expect(b.points.map((p) => p.day)).toEqual(range.days);
    expect(d.branchDaily[0]!.points.map((p) => [p.revenueCents, p.paidBills, p.bookings])).toEqual([[0, 0, 2], [1199, 1, 0], [0, 0, 0]]);
    expect(d.branchDaily[1]!.points.map((p) => [p.revenueCents, p.subtotalCents, p.sessions, p.covers])).toEqual([[0, 0, 0, 0], [3597, 3000, 0, 0], [0, 0, 3, 9]]);
    expect(d.branchDaily[2]!.points.every((p) => p.revenueCents === 0 && p.sessions === 0 && p.bookings === 0)).toBe(true);
    // 每一天：各店之和 = 品牌合计
    d.daily.forEach((p, i) => {
      for (const k of ["revenueCents", "subtotalCents", "paidBills", "bookings", "covers", "sessions"] as const)
        expect(d.branchDaily.reduce((sum, b) => sum + b.points[i]![k], 0)).toBe(p[k]);
    });
    expect(d.daily[1]).toMatchObject({ paidBills: 3, subtotalCents: 4000 });
  });
});
