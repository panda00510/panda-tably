import type { ChargeTotal, DailyRevenue } from "@/modules/billing";
import type { DailyBookings } from "@/modules/reservation";
import type { DailySessions } from "@/modules/qr-ordering";
import type { DateRange } from "./range";

/*
 * 把各模块的聚合结果拼成看板数据（纯函数，不碰数据库）。指标定义见 ARCHITECTURE 第 30 节：
 * - 营业额 = 已付账单实收（含服务费和税）；小计 = 不含费用；费用按账单快照里的名字分项。
 * - no-show 率 = 未到店 ÷（到店 + 未到店）：只看已经有结果的预订，取消和还没发生的不进分母。
 * - 取消率 = 取消 ÷ 全部预订。
 * - 翻台率 = 开台数 ÷（在用桌数 × 有开台的天数）；「有开台的天数」= 该店这个范围内至少开过一桌的日历日。
 * - 人均消费 = 营业额 ÷ 已结束会话的到店人数；只要有一个已结束会话没填人数就不给（返回 null），不拿残缺的分母算。
 */

export type BranchRef = { id: number; name: string; timeZone: string; isActive: boolean };

export type ChargeLine = { name: string; amountCents: number };

/** 一个范围内的汇总计数（可加）+ 由它们算出的比率。 */
export type Counts = {
  revenueCents: number;
  subtotalCents: number;
  paidBills: number;
  charges: ChargeLine[];
  bookings: number;
  arrivals: number;
  noShows: number;
  cancelled: number;
  overdue: number;
  bookedCovers: number;
  sessions: number;
  covers: number;
  sessionsNoParty: number;
  settledCovers: number;
  settledNoParty: number;
  /** 在用桌数 × 有开台的天数，翻台率的分母（品牌合计 = 各店之和）。 */
  tableDays: number;
};

export type Metrics = Counts & {
  /** 实收 − 小计，即所有费用之和。 */
  chargesCents: number;
  noShowRate: number | null;
  cancelRate: number | null;
  turnover: number | null;
  spendPerCoverCents: number | null;
};

export type DailyPoint = {
  day: string;
  revenueCents: number;
  subtotalCents: number;
  paidBills: number;
  bookings: number;
  covers: number;
  sessions: number;
};
export type BranchMetrics = { branch: BranchRef; tables: number; tradingDays: number; metrics: Metrics };
/** 一家门店在范围内每一天的点（与 `daily` 同样零填充、同样升序），趋势图「按门店」和 CSV 都用它。 */
export type BranchDaily = { branchId: number; points: DailyPoint[] };
/** 一道菜在范围内（全部门店）的销量，来自已付账单；金额不含费用。名字已按界面语种取好。卖得多的在前。 */
export type DishRow = { itemId: number; name: string; quantity: number; revenueCents: number };
export type Dashboard = { range: DateRange; branches: BranchMetrics[]; total: Metrics; daily: DailyPoint[]; branchDaily: BranchDaily[]; dishes: DishRow[] };

const emptyPoint = (day: string): DailyPoint => ({ day, revenueCents: 0, subtotalCents: 0, paidBills: 0, bookings: 0, covers: 0, sessions: 0 });

export const emptyCounts = (): Counts => ({
  revenueCents: 0, subtotalCents: 0, paidBills: 0, charges: [],
  bookings: 0, arrivals: 0, noShows: 0, cancelled: 0, overdue: 0, bookedCovers: 0,
  sessions: 0, covers: 0, sessionsNoParty: 0, settledCovers: 0, settledNoParty: 0, tableDays: 0,
});

const ratio = (num: number, den: number) => (den > 0 ? num / den : null);

export function withRates(c: Counts): Metrics {
  return {
    ...c,
    chargesCents: c.revenueCents - c.subtotalCents,
    noShowRate: ratio(c.noShows, c.arrivals + c.noShows),
    cancelRate: ratio(c.cancelled, c.bookings),
    turnover: ratio(c.sessions, c.tableDays),
    spendPerCoverCents: c.settledNoParty === 0 && c.settledCovers > 0 ? Math.round(c.revenueCents / c.settledCovers) : null,
  };
}

const NUMERIC = ["revenueCents", "subtotalCents", "paidBills", "bookings", "arrivals", "noShows", "cancelled", "overdue", "bookedCovers", "sessions", "covers", "sessionsNoParty", "settledCovers", "settledNoParty", "tableDays"] as const;

function addCounts(a: Counts, b: Counts): Counts {
  const out = { ...a, charges: [...a.charges] };
  for (const k of NUMERIC) out[k] += b[k];
  const merged = new Map(a.charges.map((c) => [c.name, c.amountCents]));
  for (const c of b.charges) merged.set(c.name, (merged.get(c.name) ?? 0) + c.amountCents);
  out.charges = [...merged].map(([name, amountCents]) => ({ name, amountCents }));
  return out;
}

export type Raw = {
  revenue: DailyRevenue[];
  charges: ChargeTotal[];
  bookings: DailyBookings[];
  sessions: DailySessions[];
  /** 各店在用桌台数。 */
  tables: Map<number, number>;
  dishes?: DishRow[];
};

export function buildDashboard(range: DateRange, branches: BranchRef[], raw: Raw): Dashboard {
  const inRange = new Set(range.days);
  const daily = new Map(range.days.map((day) => [day, emptyPoint(day)]));
  const dailyOf = new Map(branches.map((b) => [b.id, new Map(range.days.map((day) => [day, emptyPoint(day)]))]));
  /** 同一个数同时记到品牌合计的那天和该店的那天。 */
  const bump = (branchId: number, day: string, add: (p: DailyPoint) => void) => {
    add(daily.get(day)!);
    add(dailyOf.get(branchId)!.get(day)!);
  };
  const perBranch = new Map(branches.map((b) => [b.id, emptyCounts()]));
  const tradingDays = new Map<number, Set<string>>();

  // 窗口已经把范围外的事件挡在 SQL 里；这里再按日期过滤一次，防止窗口和日历日对不上时悄悄多算。
  for (const r of raw.revenue) {
    const c = perBranch.get(r.branchId);
    if (!c || !inRange.has(r.day)) continue;
    c.revenueCents += r.totalCents;
    c.subtotalCents += r.subtotalCents;
    c.paidBills += r.bills;
    bump(r.branchId, r.day, (p) => {
      p.revenueCents += r.totalCents;
      p.subtotalCents += r.subtotalCents;
      p.paidBills += r.bills;
    });
  }
  for (const r of raw.charges) {
    const c = perBranch.get(r.branchId);
    if (c) c.charges.push({ name: r.name, amountCents: r.amountCents });
  }
  for (const r of raw.bookings) {
    const c = perBranch.get(r.branchId);
    if (!c || !inRange.has(r.day)) continue;
    c.bookings += r.bookings;
    c.arrivals += r.arrivals;
    c.noShows += r.noShows;
    c.cancelled += r.cancelled;
    c.overdue += r.overdue;
    c.bookedCovers += r.bookedCovers;
    bump(r.branchId, r.day, (p) => {
      p.bookings += r.bookings;
    });
  }
  for (const r of raw.sessions) {
    const c = perBranch.get(r.branchId);
    if (!c || !inRange.has(r.day)) continue;
    c.sessions += r.sessions;
    c.covers += r.covers;
    c.sessionsNoParty += r.noParty;
    c.settledCovers += r.settledCovers;
    c.settledNoParty += r.settledNoParty;
    bump(r.branchId, r.day, (p) => {
      p.sessions += r.sessions;
      p.covers += r.covers;
    });
    if (!tradingDays.has(r.branchId)) tradingDays.set(r.branchId, new Set());
    tradingDays.get(r.branchId)!.add(r.day);
  }

  const rows: BranchMetrics[] = branches.map((branch) => {
    const counts = perBranch.get(branch.id)!;
    const tables = raw.tables.get(branch.id) ?? 0;
    const days = tradingDays.get(branch.id)?.size ?? 0;
    counts.tableDays = tables * days;
    return { branch, tables, tradingDays: days, metrics: withRates(counts) };
  });

  const total = withRates(rows.reduce((sum, r) => addCounts(sum, r.metrics), emptyCounts()));
  return {
    range,
    branches: rows,
    total,
    daily: range.days.map((d) => daily.get(d)!),
    dishes: raw.dishes ?? [],
    branchDaily: branches.map((b) => ({ branchId: b.id, points: range.days.map((d) => dailyOf.get(b.id)!.get(d)!) })),
  };
}
