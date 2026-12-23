import { money, toCsv, type CsvCell } from "@/lib/csv";
import type { Dashboard } from "./compose";

import type { ExportKind } from "./export-href";

// 四份导出（EXPORT_KINDS 在 export-href.ts，客户端菜单也要用）。每份对应看板上的一块数据，口径和看板一致（ARCHITECTURE 第 30 / 40 节）。

/** 本语种的表头 / 状态文字（调用方从 messages 取，这里只管排列）。 */
export type ExportLabels = Record<
  | "day" | "branch" | "timeZone" | "status" | "active" | "paused" | "tables" | "tradingDays"
  | "revenue" | "subtotal" | "charges" | "paidBills" | "covers" | "seatings" | "bookings"
  | "arrivals" | "noShows" | "cancelled" | "noShowRate" | "cancelRate" | "turnover" | "spendPerCover"
  | "dish" | "quantity" | "dishRevenue",
  string
>;

const percent = (r: number | null) => (r === null ? null : Math.round(r * 10_000) / 100);
const round2 = (n: number | null) => (n === null ? null : Math.round(n * 100) / 100);

/**
 * 表格行（第一行是表头）。只含门店名和聚合数字，没有客人姓名 / 电话。
 * 金额一律是纯数字（12.34，单位见表头，不带符号）；比例是百分数（12.5 = 12.5%）；算不出来的（分母为 0）留空，不写 0。
 */
export function exportRows(kind: ExportKind, data: Dashboard, l: ExportLabels): CsvCell[][] {
  if (kind === "dishes") {
    return [[l.dish, l.quantity, l.dishRevenue], ...data.dishes.map((d) => [d.name, d.quantity, money(d.revenueCents)])];
  }
  if (kind === "ledger") {
    return [
      [l.day, l.paidBills, l.subtotal, l.charges, l.revenue],
      ...data.daily.map((p) => [p.day, p.paidBills, money(p.subtotalCents), money(p.revenueCents - p.subtotalCents), money(p.revenueCents)]),
    ];
  }
  if (kind === "daily") {
    const names = new Map(data.branches.map((b) => [b.branch.id, b.branch.name]));
    return [
      [l.day, l.branch, l.revenue, l.subtotal, l.charges, l.paidBills, l.covers, l.seatings, l.bookings],
      ...data.branchDaily.flatMap((b) =>
        b.points.map((p) => [p.day, names.get(b.branchId) ?? "", money(p.revenueCents), money(p.subtotalCents), money(p.revenueCents - p.subtotalCents), p.paidBills, p.covers, p.sessions, p.bookings]),
      ),
    ];
  }
  return [
    [l.branch, l.timeZone, l.status, l.tables, l.tradingDays, l.revenue, l.subtotal, l.charges, l.paidBills, l.covers, l.seatings, l.bookings, l.arrivals, l.noShows, l.cancelled, l.noShowRate, l.cancelRate, l.turnover, l.spendPerCover],
    ...data.branches.map(({ branch, tables, tradingDays, metrics: m }) => {
      return [
        branch.name, branch.timeZone, branch.isActive ? l.active : l.paused, tables, tradingDays,
        money(m.revenueCents), money(m.subtotalCents), money(m.chargesCents), m.paidBills, m.covers, m.sessions, m.bookings, m.arrivals, m.noShows, m.cancelled,
        percent(m.noShowRate), percent(m.cancelRate), round2(m.turnover), m.spendPerCoverCents === null ? null : money(m.spendPerCoverCents),
      ];
    }),
  ];
}

export const exportCsv = (kind: ExportKind, data: Dashboard, labels: ExportLabels) => toCsv(exportRows(kind, data, labels));

/** 文件名只含 ASCII：Content-Disposition 里不用处理编码。 */
export const exportFilename = (kind: ExportKind, range: { from: string; to: string }) => `panda-tably-${kind}_${range.from}_${range.to}.csv`;
