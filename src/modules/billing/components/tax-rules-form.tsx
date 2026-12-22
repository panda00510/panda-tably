"use client";

import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { FormSection } from "@/components/form-section";
import { SaveBar } from "@/components/save-bar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type { SaveTaxRulesResult, TaxRuleDraft } from "../bill-types";
import { calculateBill, MAX_RULES, taxRulesInput, type OrderType } from "../tax";

type Row = { name: string; rate: string; cascading: boolean };
type Rows = Record<OrderType, Row[]>;
const TYPES = ["dine_in", "takeaway"] as const;
const toRows = (rules: TaxRuleDraft[]): Row[] => rules.map((r) => ({ name: r.name, rate: String(r.rateBp / 100), cascading: r.cascading }));
/** "9" / "7.5" / "0.25" → 900 / 750 / 25 基点；空或格式不对返回 NaN（交给 zod 报错）。 */
const rateToBp = (s: string) => (/^\d{1,3}(\.\d{1,2})?$/.test(s.trim()) ? Math.round(Number(s) * 100) : NaN);
const toRules = (rows: Row[]) => rows.map((r) => ({ name: r.name, rateBp: rateToBp(r.rate), cascading: r.cascading }));
const badRate = (r: Row) => !(rateToBp(r.rate) <= 10_000);
const badName = (r: Row) => r.name.trim() === "";

/**
 * 税费规则编辑（分店经理）：堂食、外带各一组有序规则，顺序就是计算顺序；「叠加」= 这项的基数包含前面已算出的费用
 * （堂食的 GST 叠在 Service Charge 之上）。校验用服务端同一个 zod schema，保存时服务端再校验一次。
 * 两组共用一个保存区。没配置过的类型显示默认值和一条提醒：保存之前结账会报错。
 * reviewed = false：默认值还没人确认过，不改也能保存（开店清单的一步）。
 */
export function TaxRulesForm({
  initial,
  defaults,
  reviewed = true,
  action,
}: {
  initial: Record<OrderType, TaxRuleDraft[]>;
  defaults: Record<OrderType, TaxRuleDraft[]>;
  reviewed?: boolean;
  action: (changes: Partial<Record<OrderType, TaxRuleDraft[]>>) => Promise<SaveTaxRulesResult>;
}) {
  const t = useTranslations("TaxRules");
  const shown = (): Rows => ({
    dine_in: toRows(initial.dine_in.length > 0 ? initial.dine_in : defaults.dine_in),
    takeaway: toRows(initial.takeaway.length > 0 ? initial.takeaway : defaults.takeaway),
  });
  const [rows, setRows] = useState(shown);
  const [saved, setSaved] = useState(() => JSON.stringify(shown()));
  const [missing, setMissing] = useState<OrderType[]>(() => TYPES.filter((type) => initial[type].length === 0));
  const [confirmed, setConfirmed] = useState(reviewed);
  const [pending, startTransition] = useTransition();

  const base = JSON.parse(saved) as Rows;
  const changedTypes = TYPES.filter((type) => JSON.stringify(rows[type]) !== JSON.stringify(base[type]));
  const problems = TYPES.flatMap((type) => rows[type]).filter((r) => badRate(r) || badName(r)).length;

  const save = () =>
    startTransition(async () => {
      // 第一次确认时两组都写；之后只写改过的和还没配置的。
      const targets = TYPES.filter((type) => !confirmed || changedTypes.includes(type) || missing.includes(type));
      try {
        const r = await action(Object.fromEntries(targets.map((type) => [type, toRules(rows[type])])));
        if (!r.ok) {
          toast.error(t("errors.rejected"));
          return;
        }
        setSaved(JSON.stringify(rows));
        setMissing([]);
        setConfirmed(true);
        toast.success(t("saved"));
      } catch {
        toast.error(t("errors.failed"));
      }
    });

  return (
    <div data-settings-form className="space-y-6">
      {!confirmed && missing.length === 0 && (
        <p role="status" className="rounded-lg border border-status-dining/40 bg-status-dining-soft px-4 py-3 text-sm text-status-dining-foreground">
          {t("unconfirmed")}
        </p>
      )}
      {TYPES.map((type) => (
        <RuleGroup
          key={type}
          title={t(`types.${type}`)}
          description={t(`typeHints.${type}`)}
          configured={!missing.includes(type)}
          rows={rows[type]}
          onChange={(next) => setRows((all) => ({ ...all, [type]: next(all[type]) }))}
        />
      ))}
      <SaveBar
        dirty={changedTypes.length > 0 || missing.length > 0 || !confirmed}
        changed={changedTypes.length > 0}
        unconfirmed={!confirmed}
        pending={pending}
        problems={problems}
        label={confirmed ? t("save") : t("confirmDefaults")}
        onSave={save}
        onDiscard={() => setRows(base)}
      />
    </div>
  );
}

function RuleGroup({
  title,
  description,
  configured,
  rows,
  onChange,
}: {
  title: string;
  description: string;
  configured: boolean;
  rows: Row[];
  onChange: (next: (rows: Row[]) => Row[]) => void;
}) {
  const t = useTranslations("TaxRules");
  const format = useFormatter();
  const update = (i: number, patch: Partial<Row>) => onChange((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const move = (i: number, d: -1 | 1) =>
    onChange((rs) => {
      const next = [...rs];
      [next[i], next[i + d]] = [next[i + d]!, next[i]!];
      return next;
    });
  // $100 的账单按现在填的规则算一遍。
  const parsed = taxRulesInput.min(1).safeParse(toRules(rows));
  const total = parsed.success ? calculateBill(10_000, parsed.data).totalCents : null;

  return (
    <FormSection wide title={title} description={description}>
      {!configured && (
        <p role="status" className="rounded-lg border border-status-dining/50 bg-status-dining-soft p-3 text-sm text-status-dining-foreground">
          {t("notConfigured")}
        </p>
      )}
      <ol className="space-y-3">
        {rows.map((r, i) => {
          const error = badName(r) ? t("errors.name") : badRate(r) ? t("errors.rate") : null;
          return (
            <li key={i} className="space-y-2 rounded-lg border bg-background p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="w-5 text-sm text-muted-foreground tabular-nums">{i + 1}</span>
                <Input aria-label={t("name")} value={r.name} maxLength={60} onChange={(e) => update(i, { name: e.target.value })} aria-invalid={badName(r) || undefined} className="h-10 min-w-0 flex-1 basis-24" />
                <div className="flex items-center gap-1.5">
                  <Input aria-label={t("rate")} inputMode="decimal" autoComplete="off" value={r.rate} onChange={(e) => update(i, { rate: e.target.value })} aria-invalid={badRate(r) || undefined} className="h-10 w-20 tabular-nums" />
                  <span className="text-sm text-muted-foreground">%</span>
                </div>
              </div>
              {error && (
                <p role="alert" className="pl-7 text-sm text-destructive">
                  {error}
                </p>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2 pl-7">
                <label className="flex min-h-10 items-center gap-2 text-sm">
                  <Switch checked={r.cascading} onCheckedChange={(v) => update(i, { cascading: v })} aria-label={t("cascading")} />
                  <span>{t("cascading")}</span>
                </label>
                <div className="flex gap-1">
                  <Button variant="ghost" size="icon" className="size-10" aria-label={t("moveUp")} disabled={i === 0} onClick={() => move(i, -1)}>
                    <ArrowUp aria-hidden />
                  </Button>
                  <Button variant="ghost" size="icon" className="size-10" aria-label={t("moveDown")} disabled={i === rows.length - 1} onClick={() => move(i, 1)}>
                    <ArrowDown aria-hidden />
                  </Button>
                  <Button variant="ghost" size="icon" className="size-10" aria-label={t("remove")} disabled={rows.length === 1} onClick={() => onChange((rs) => rs.filter((_, j) => j !== i))}>
                    <Trash2 aria-hidden />
                  </Button>
                </div>
              </div>
            </li>
          );
        })}
      </ol>
      <p className="text-sm text-muted-foreground">{t("orderHint")}</p>
      {total !== null && (
        <p className="rounded-lg bg-brand-soft/60 px-3 py-2 text-sm font-medium tabular-nums">
          {t("example", { total: format.number(total / 100, "price") })}
        </p>
      )}
      <Button variant="outline" className="h-10" disabled={rows.length >= MAX_RULES} onClick={() => onChange((rs) => [...rs, { name: "", rate: "0", cascading: false }])}>
        <Plus aria-hidden />
        {t("add")}
      </Button>
    </FormSection>
  );
}
