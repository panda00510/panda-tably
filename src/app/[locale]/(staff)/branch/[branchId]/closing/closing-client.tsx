"use client";

import { Printer } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { parsePriceInput } from "@/lib/money";
import { cn } from "@/lib/utils";
import type { CorrectionResult, PaymentMethod } from "@/modules/billing";
import { PAYMENT_METHODS } from "@/modules/billing/components";
import { newKey } from "@/modules/qr-ordering/components";
import type { ClosingData } from "./load";

export function PrintButton() {
  const t = useTranslations("Closing");
  return (
    <Button className="h-11" onClick={() => window.print()}>
      <Printer aria-hidden />
      {t("print")}
    </Button>
  );
}

/** 清点现金：和应有现金对一下差多少。只在屏幕和打印件上，不保存。没填时打印出一条手写线。 */
export function CashCount({ expectedCents }: { expectedCents: number }) {
  const t = useTranslations("Closing.cash");
  const format = useFormatter();
  const money = (c: number) => format.number(c / 100, "price");
  const [raw, setRaw] = useState("");
  const counted = parsePriceInput(raw.replaceAll(",", ""));
  const diff = counted === null ? null : counted - expectedCents;

  return (
    <div className="space-y-3 text-sm">
      <dl className="space-y-1.5 tabular-nums">
        <div className="flex justify-between gap-3">
          <dt>{t("expected")}</dt>
          <dd className="font-medium">{money(expectedCents)}</dd>
        </div>
        <div className="hidden justify-between gap-3 print:flex">
          <dt>{t("counted")}</dt>
          <dd className="font-medium">{counted === null ? "________" : money(counted)}</dd>
        </div>
      </dl>
      <label className="block space-y-1.5 print:hidden">
        <span>{t("counted")}</span>
        <Input inputMode="decimal" autoComplete="off" placeholder="0.00" value={raw} onChange={(e) => setRaw(e.target.value)} aria-invalid={raw.trim() !== "" && counted === null} className="h-11 text-base tabular-nums" />
      </label>
      {raw.trim() !== "" && counted === null && (
        <p role="alert" className="text-destructive print:hidden">
          {t("invalid")}
        </p>
      )}
      {diff !== null && (
        <p role="status" className={cn("rounded-lg px-3 py-2 font-medium tabular-nums print:px-0", diff === 0 ? "bg-brand-soft text-brand" : "bg-status-dining-soft text-status-dining-foreground")}>
          {diff === 0 ? t("matches") : diff > 0 ? t("over", { amount: money(diff) }) : t("short", { amount: money(-diff) })}
        </p>
      )}
      <p className="text-xs text-muted-foreground print:hidden">{t("notSaved")}</p>
    </div>
  );
}

type Bill = ClosingData["bills"][number];
export type CorrectAction = (billId: number, input: { from: PaymentMethod; to: PaymentMethod; requestKey: string }) => Promise<CorrectionResult>;

/** 这一天的已付账单。当前营业日可以更正付款方式（只改方式，不改金额），改过的每一步都列在账单下面。 */
export function BillList({ bills, timeZone, correct }: { bills: Bill[]; timeZone: string; correct: CorrectAction | null }) {
  const t = useTranslations("Closing.bills");
  const tm = useTranslations("Billing.methods");
  const format = useFormatter();
  const money = (c: number) => format.number(c / 100, "price");
  const time = (ms: number) => format.dateTime(new Date(ms), { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone });
  // 正在改哪一张：打开时定好 requestKey，失败重试用同一个，只会记一步。
  const [editing, setEditing] = useState<{ id: number; to: PaymentMethod | null; key: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async (bill: Bill) => {
    if (!correct || !editing?.to) return;
    setSaving(true);
    const r = await correct(bill.id, { from: bill.method, to: editing.to, requestKey: editing.key }).catch(() => null);
    setSaving(false);
    if (!r) return void toast.error(t("failed"));
    setEditing(null);
    if (r.ok) toast.success(t("changedToast", { code: bill.tableCode, method: tm(editing.to) }));
    else toast.error(t(`errors.${r.reason}`));
  };

  return (
    <ul className="divide-y">
      {bills.map((b) => {
        const open = editing?.id === b.id;
        return (
          <li key={b.id} className="break-inside-avoid py-3 text-sm first:pt-0 last:pb-0 print:py-1.5">
            {/* 窄屏放不下时，金额和按钮整组换到下一行，不把左边的字挤成一列。 */}
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
              <p className="min-w-28 flex-1 tabular-nums">
                <span className="text-muted-foreground">{time(b.paidAt)}</span> <span className="font-semibold">{t("table", { code: b.tableCode })}</span>
                <span className="block text-muted-foreground">
                  {tm(b.method)}
                  {b.changes.length > 0 && ` · ${t("originally", { method: tm(b.changes[0]!.from) })}`}
                </span>
              </p>
              <div className="ml-auto flex shrink-0 items-center gap-3">
                <span className="font-semibold tabular-nums">{money(b.totalCents)}</span>
                {correct && !open && (
                  <Button
                    variant="outline"
                    className="h-11 print:hidden"
                    aria-label={t("changeLabel", { code: b.tableCode, time: time(b.paidAt) })}
                    onClick={() => setEditing({ id: b.id, to: null, key: newKey() })}
                  >
                    {t("change")}
                  </Button>
                )}
              </div>
            </div>
            {b.changes.length > 0 && (
              <ul className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                {b.changes.map((c) => (
                  <li key={c.id}>{t("history", { from: tm(c.from), to: tm(c.to), name: c.by ?? t("unknownStaff"), time: time(c.at) })}</li>
                ))}
              </ul>
            )}
            {open && correct && (
              <form
                aria-label={t("changeLabel", { code: b.tableCode, time: time(b.paidAt) })}
                className="mt-3 space-y-3 rounded-xl border bg-muted/40 p-3 print:hidden"
                onSubmit={(e) => {
                  e.preventDefault();
                  void save(b);
                }}
              >
                <fieldset className="space-y-2">
                  <legend className="mb-2 font-medium">{t("actuallyPaid", { amount: money(b.totalCents) })}</legend>
                  <div className="flex flex-wrap gap-2">
                    {PAYMENT_METHODS.filter((m) => m !== b.method).map((m) => (
                      <label
                        key={m}
                        className={cn(
                          "flex h-11 min-w-24 cursor-pointer items-center justify-center rounded-lg border px-4 font-medium has-focus-visible:ring-3 has-focus-visible:ring-ring/50",
                          editing.to === m ? "border-primary bg-brand-soft ring-1 ring-primary" : "bg-card",
                        )}
                      >
                        <input type="radio" name={`method-${b.id}`} className="sr-only" checked={editing.to === m} onChange={() => setEditing({ ...editing, to: m, key: newKey() })} />
                        {tm(m)}
                      </label>
                    ))}
                  </div>
                </fieldset>
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" className="h-11" disabled={!editing.to || saving}>
                    {t("save")}
                  </Button>
                  <Button type="button" variant="ghost" className="h-11" onClick={() => setEditing(null)}>
                    {t("cancel")}
                  </Button>
                </div>
              </form>
            )}
          </li>
        );
      })}
    </ul>
  );
}
