import { localize } from "@/i18n/localized-text";
import type { Locale } from "@/i18n/routing";
import { money, toCsv, type CsvCell } from "@/lib/csv";
import { zonedParts } from "@/lib/time";
import type { PaymentMethod } from "@/modules/billing";
import type { CancelReason } from "@/modules/qr-ordering";
import type { ClosingData } from "./load";

export const CLOSING_LABELS = [
  "title", "branch", "day", "status", "complete", "stillOpen", "method", "bills", "amount", "subtotal", "total", "paidBills", "average",
  "time", "table", "originalMethod", "charges", "from", "to", "by", "dish", "quantity", "value", "reason", "note", "served", "yes", "no",
  "corrections", "cancelled", "writeOffs", "dishesValue", "writtenOff", "notRecorded",
] as const;
export type ClosingLabels = Record<(typeof CLOSING_LABELS)[number], string> & {
  methods: Record<PaymentMethod, string>;
  reasons: Record<CancelReason, string>;
};

/** 日结 CSV：合计、各付款方式、账单、更正、退菜、未收款关台，一段一段空行隔开。现金清点只在屏幕和打印件上，不在这里。 */
export function closingRows(data: ClosingData, l: ClosingLabels, locale: Locale): CsvCell[][] {
  const at = (ms: number) => {
    const p = zonedParts(new Date(ms), data.branch.timeZone);
    return `${p.date} ${String(Math.floor(p.minutes / 60)).padStart(2, "0")}:${String(p.minutes % 60).padStart(2, "0")}`;
  };
  const t = data.takings;
  const corrections = data.bills.flatMap((b) => b.changes.map((c) => [at(c.at), b.tableCode, l.methods[c.from], l.methods[c.to], c.by ?? ""]));
  return [
    [l.title],
    [l.branch, localize(data.branch.name, locale)],
    [l.day, data.date],
    [l.status, data.date === data.today ? l.stillOpen : l.complete],
    [],
    [l.method, l.bills, l.amount],
    ...t.methods.map((m) => [l.methods[m.method], m.bills, money(m.totalCents)]),
    [],
    [l.subtotal, money(t.subtotalCents)],
    ...t.charges.map((c) => [c.name, money(c.amountCents)]),
    [l.total, money(t.totalCents)],
    [l.paidBills, t.bills],
    [l.average, t.averageCents === null ? null : money(t.averageCents)],
    [],
    [l.time, l.table, l.method, l.originalMethod, l.subtotal, l.charges, l.total],
    ...data.bills.map((b) => [
      at(b.paidAt), b.tableCode, l.methods[b.method], l.methods[b.changes[0]?.from ?? b.method],
      money(b.subtotalCents), money(b.totalCents - b.subtotalCents), money(b.totalCents),
    ]),
    [],
    [l.corrections],
    [l.time, l.table, l.from, l.to, l.by],
    ...corrections,
    [],
    [l.cancelled],
    [l.time, l.table, l.dish, l.quantity, l.value, l.reason, l.note, l.served, l.by],
    ...data.cancellations.map((c) => [
      at(c.at), c.tableCode, localize(c.name, locale), c.quantity, money(c.valueCents), l.reasons[c.reason], c.note ?? "", c.served ? l.yes : l.no, c.by ?? "",
    ]),
    [],
    [l.writeOffs],
    [l.time, l.table, l.by, l.dishesValue, l.writtenOff],
    ...data.writeOffs.map((w) => [
      at(w.at), w.tableCode, w.by ?? l.notRecorded, money(w.subtotalCents), w.totalCents === null ? l.notRecorded : money(w.totalCents),
    ]),
  ];
}

export const closingCsv = (data: ClosingData, labels: ClosingLabels, locale: Locale) => toCsv(closingRows(data, labels, locale));
