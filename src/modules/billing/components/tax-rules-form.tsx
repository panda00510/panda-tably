"use client";

import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { FormSection } from "@/components/form-section";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import type { SaveTaxRulesResult, TaxRuleDraft } from "../bill-types";
import { MAX_RULES, taxRulesInput, type OrderType } from "../tax";

type Row = { name: string; rate: string; cascading: boolean };
const toRows = (rules: TaxRuleDraft[]): Row[] => rules.map((r) => ({ name: r.name, rate: String(r.rateBp / 100), cascading: r.cascading }));
/** "9" / "7.5" / "0.25" → 900 / 750 / 25 基点；空或格式不对返回 NaN（交给 zod 报错）。 */
const rateToBp = (s: string) => (/^\d{1,3}(\.\d{1,2})?$/.test(s.trim()) ? Math.round(Number(s) * 100) : NaN);
const toRules = (rows: Row[]) => rows.map((r) => ({ name: r.name, rateBp: rateToBp(r.rate), cascading: r.cascading }));

/**
 * 税费规则编辑（分店经理）：堂食、外带各一组有序规则，顺序就是计算顺序；「叠加」= 这项的基数包含前面已算出的费用
 * （堂食的 GST 叠在 Service Charge 之上）。校验用服务端同一个 zod schema，保存时服务端再校验一次。
 * 没配置过的类型显示默认值和一条提醒：保存之前结账会报错。
 */
export function TaxRulesForm({
  initial,
  defaults,
  action,
}: {
  initial: Record<OrderType, TaxRuleDraft[]>;
  defaults: Record<OrderType, TaxRuleDraft[]>;
  action: (orderType: OrderType, rules: TaxRuleDraft[]) => Promise<SaveTaxRulesResult>;
}) {
  const t = useTranslations("TaxRules");
  return (
    <div className="space-y-8">
      {(["dine_in", "takeaway"] as const).map((type) => (
        <RuleGroup key={type} type={type} title={t(`types.${type}`)} description={t(`typeHints.${type}`)} configured={initial[type].length > 0} initial={initial[type].length > 0 ? initial[type] : defaults[type]} action={action} />
      ))}
    </div>
  );
}

function RuleGroup({
  type,
  title,
  description,
  configured,
  initial,
  action,
}: {
  type: OrderType;
  title: string;
  description: string;
  configured: boolean;
  initial: TaxRuleDraft[];
  action: (orderType: OrderType, rules: TaxRuleDraft[]) => Promise<SaveTaxRulesResult>;
}) {
  const t = useTranslations("TaxRules");
  const uid = useId();
  const [rows, setRows] = useState(() => toRows(initial));
  const [saved, setSaved] = useState(() => (configured ? JSON.stringify(toRows(initial)) : null)); // 没配置过：一直算「有改动」，必须点保存
  const [pending, startTransition] = useTransition();

  const parsed = useMemo(() => taxRulesInput.min(1).safeParse(toRules(rows)), [rows]);
  const dirty = JSON.stringify(rows) !== saved;
  const update = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const move = (i: number, d: -1 | 1) =>
    setRows((rs) => {
      const next = [...rs];
      [next[i], next[i + d]] = [next[i + d]!, next[i]!];
      return next;
    });
  const rowError = (r: Row) => (Number.isNaN(rateToBp(r.rate)) || rateToBp(r.rate) > 10_000 ? t("errors.rate") : r.name.trim() === "" ? t("errors.name") : null);

  const save = () =>
    startTransition(async () => {
      if (!parsed.success) return;
      try {
        const r = await action(type, parsed.data);
        if (r.ok) {
          setSaved(JSON.stringify(rows));
          toast.success(t("saved"));
        } else toast.error(t("errors.rejected"));
      } catch {
        toast.error(t("errors.failed"));
      }
    });

  return (
    <FormSection title={title} description={description}>
      {!configured && (
        <p role="status" className="rounded-lg border border-status-dining/50 bg-status-dining-soft p-3 text-sm text-status-dining-foreground">
          {t("notConfigured")}
        </p>
      )}
      <ol className="space-y-3">
        {rows.map((r, i) => {
          const err = rowError(r);
          return (
            <li key={i} className="space-y-2 rounded-lg border bg-background p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="w-5 text-sm text-muted-foreground tabular-nums">{i + 1}</span>
                <Input aria-label={t("name")} value={r.name} maxLength={60} onChange={(e) => update(i, { name: e.target.value })} className="h-10 min-w-0 flex-1 basis-40" />
                <div className="flex items-center gap-1.5">
                  <Input aria-label={t("rate")} inputMode="decimal" autoComplete="off" value={r.rate} onChange={(e) => update(i, { rate: e.target.value })} aria-invalid={err ? true : undefined} className="h-10 w-20 tabular-nums" />
                  <span className="text-sm text-muted-foreground">%</span>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pl-7">
                <label className="flex items-center gap-2 text-sm">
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
                  <Button variant="ghost" size="icon" className="size-10" aria-label={t("remove")} disabled={rows.length === 1} onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}>
                    <Trash2 aria-hidden />
                  </Button>
                </div>
              </div>
              {err && <p className="pl-7 text-sm text-destructive">{err}</p>}
            </li>
          );
        })}
      </ol>
      <p id={`${uid}-hint`} className="text-sm text-muted-foreground">
        {t("orderHint")}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" className="h-10" disabled={rows.length >= MAX_RULES} onClick={() => setRows((rs) => [...rs, { name: "", rate: "0", cascading: false }])}>
          <Plus aria-hidden />
          {t("add")}
        </Button>
        <Button className="h-10" disabled={!parsed.success || !dirty || pending} onClick={save}>
          {t("save")}
        </Button>
      </div>
    </FormSection>
  );
}
