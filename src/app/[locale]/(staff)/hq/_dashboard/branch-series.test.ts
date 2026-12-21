import { describe, expect, test } from "vitest";
import { buildSeries, MAX_SERIES, OTHER, seriesColor } from "./branch-series";
import type { BranchDaily, BranchRef, DailyPoint } from "./compose";

const DAYS = ["2026-12-16", "2026-12-17"];
const ref = (id: number): BranchRef => ({ id, name: `B${id}`, timeZone: "Asia/Singapore", isActive: true });
const pt = (day: string, over: Partial<DailyPoint> = {}): DailyPoint => ({ day, revenueCents: 0, subtotalCents: 0, paidBills: 0, bookings: 0, covers: 0, sessions: 0, ...over });
/** 每家门店每天营业额 = revenue[i]。 */
const daily = (id: number, revenue: number[]): BranchDaily => ({ branchId: id, points: DAYS.map((d, i) => pt(d, { revenueCents: revenue[i]!, bookings: 1 })) });

describe("buildSeries", () => {
  test("up to 8 branches: one series each, colour slot = position in the branch list, zero-activity branches kept", () => {
    const branches = [ref(10), ref(20), ref(30)];
    const s = buildSeries(branches, [daily(10, [100, 200]), daily(20, [0, 0]), daily(30, [5, 0])]);
    expect(s.map((x) => [x.key, x.name, x.slot])).toEqual([["10", "B10", 1], ["20", "B20", 2], ["30", "B30", 3]]);
    expect(s[1]!.points.every((p) => p.revenueCents === 0)).toBe(true);
    expect(seriesColor(s[0]!)).toBe("var(--series-1)");
  });

  test("exactly 8 branches is still 8 lines, no Others", () => {
    const ids = Array.from({ length: MAX_SERIES }, (_, i) => i + 1);
    const s = buildSeries(ids.map(ref), ids.map((id) => daily(id, [id, id])));
    expect(s).toHaveLength(8);
    expect(s.some((x) => x.key === OTHER)).toBe(false);
  });

  test("more than 8: top 7 by revenue keep their own line (slots follow list order), the rest add up into Others", () => {
    const ids = Array.from({ length: 10 }, (_, i) => i + 1); // 门店 1…10，营业额 = 10 × id，所以 4…10 是前 7
    const s = buildSeries(ids.map(ref), ids.map((id) => daily(id, [id * 10, id * 10 + 1])));
    expect(s.map((x) => x.key)).toEqual(["4", "5", "6", "7", "8", "9", "10", OTHER]);
    expect(s.slice(0, 7).map((x) => x.slot)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    const other = s[7]!;
    expect(other).toMatchObject({ name: null, slot: null, merged: 3 });
    expect(other.points.map((p) => p.revenueCents)).toEqual([60, 63]); // 门店 1+2+3
    expect(other.points.map((p) => p.bookings)).toEqual([3, 3]);
    expect(other.points.map((p) => p.day)).toEqual(DAYS);
    expect(seriesColor(other)).toBe("var(--series-other)");
    // 品牌合计 = 所有序列之和：并入「其他」不丢数
    const total = (list: typeof s) => list.reduce((sum, x) => sum + x.points.reduce((a, p) => a + p.revenueCents, 0), 0);
    expect(total(s)).toBe(ids.reduce((sum, id) => sum + id * 20 + 1, 0));
  });

  test("ties and zero-activity branches rank by covers, bookings, then list order — and ranking ignores the chosen metric", () => {
    const ids = Array.from({ length: 9 }, (_, i) => i + 1);
    const branchDaily = ids.map((id) => ({ branchId: id, points: DAYS.map((d) => pt(d)) })); // 全 0
    branchDaily[8]!.points[0]!.covers = 4; // 只有门店 9 有到店人数
    const s = buildSeries(ids.map(ref), branchDaily);
    // 门店 9 因到店人数排第一而保留；其余平手按列表顺序：1…6 留下，7 和 8 并入其他
    expect(s.map((x) => x.key)).toEqual(["1", "2", "3", "4", "5", "6", "9", OTHER]);
    expect(s[7]!.merged).toBe(2);
  });

  test("a branch missing from the daily data gets an empty series instead of crashing", () => {
    const s = buildSeries([ref(1), ref(2)], [daily(1, [1, 2])]);
    expect(s[1]!.points).toEqual([]);
  });
});
