import type { BranchDaily, BranchRef, DailyPoint } from "./compose";

/** 图上最多几条线：超出时留最重要的 7 家，其余并成「其他」（第 8 条，中性灰）。 */
export const MAX_SERIES = 8;
/** 分类色一共 8 个（globals.css 的 --series-1…8），顺序固定。 */
export const OTHER = "other";

export type Series = {
  /** 门店 id，或 "other"。 */
  key: string;
  /** 门店名；「其他」没有名字，由界面用文案补。 */
  name: string | null;
  /** 1…8 对应 --series-N；null = 「其他」，用中性色。 */
  slot: number | null;
  /** 并入「其他」的门店数（只有「其他」有）。 */
  merged: number;
  points: DailyPoint[];
};

const sum = (points: DailyPoint[], pick: (p: DailyPoint) => number) => points.reduce((s, p) => s + pick(p), 0);
const add = (a: DailyPoint, b: DailyPoint): DailyPoint => ({
  day: a.day,
  revenueCents: a.revenueCents + b.revenueCents,
  subtotalCents: a.subtotalCents + b.subtotalCents,
  paidBills: a.paidBills + b.paidBills,
  bookings: a.bookings + b.bookings,
  covers: a.covers + b.covers,
  sessions: a.sessions + b.sessions,
});

/**
 * 每家门店一条序列。颜色跟着门店走（按门店在列表里的顺序占 1…8 号色），不跟排名，所以切换指标、隐藏别的线都不会让谁换色。
 * 门店数 ≤ 8：每家一条，没有任何活动的门店也留着（一条贴着 0 的线，如实说明它没数据）。
 * 门店数 > 8：按范围内的营业额（再看到店人数、订座数，最后看列表顺序）取前 7 家，其余并成一条「其他」；
 * 挑选标准与当前指标无关，所以切换指标时留下的是同一批门店。
 */
export function buildSeries(branches: BranchRef[], branchDaily: BranchDaily[]): Series[] {
  const byId = new Map(branchDaily.map((b) => [b.branchId, b.points]));
  const all = branches.map((b, order) => ({ branch: b, order, points: byId.get(b.id) ?? [] }));
  const toSeries = (e: (typeof all)[number], slot: number): Series => ({ key: String(e.branch.id), name: e.branch.name, slot, merged: 0, points: e.points });
  if (all.length <= MAX_SERIES) return all.map((e, i) => toSeries(e, i + 1));

  const rank = (e: (typeof all)[number]) => [sum(e.points, (p) => p.revenueCents), sum(e.points, (p) => p.covers), sum(e.points, (p) => p.bookings)];
  const kept = new Set(
    [...all]
      .sort((a, b) => {
        const [ra, rb] = [rank(a), rank(b)];
        for (let i = 0; i < ra.length; i++) if (ra[i] !== rb[i]) return rb[i]! - ra[i]!;
        return a.order - b.order;
      })
      .slice(0, MAX_SERIES - 1)
      .map((e) => e.order),
  );
  const shown = all.filter((e) => kept.has(e.order)).map((e, i) => toSeries(e, i + 1));
  const rest = all.filter((e) => !kept.has(e.order));
  const days = rest[0]?.points ?? [];
  const merged = days.map((_, i) => rest.reduce<DailyPoint>((acc, e) => add(acc, e.points[i]!), { ...days[i]!, revenueCents: 0, subtotalCents: 0, paidBills: 0, bookings: 0, covers: 0, sessions: 0 }));
  return [...shown, { key: OTHER, name: null, slot: null, merged: rest.length, points: merged }];
}

/** 序列在图里的颜色（CSS 变量引用，真实色值只在 globals.css 的 token 里）。 */
export const seriesColor = (s: Pick<Series, "slot">) => (s.slot === null ? "var(--series-other)" : `var(--series-${s.slot})`);
