"use client";

import { useTranslations } from "next-intl";
import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { FormField, FormSection } from "@/components/form-section";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { BookingRules } from "../availability";
import { bookingRulesSchema, RULE_FIELDS, RULE_LIMITS, type BookingRulesInput, type RuleField } from "../rules";

export type SaveRulesResult = { ok: true } | { ok: false; error: "invalid" };

type Values = Record<RuleField, string>;
const toValues = (r: Required<BookingRules>): Values => Object.fromEntries(RULE_FIELDS.map((f) => [f, String(r[f])])) as Values;
const toNumbers = (v: Values) => Object.fromEntries(RULE_FIELDS.map((f) => [f, v[f].trim() === "" ? NaN : Number(v[f])]));

/**
 * 订座规则表单。校验用的是服务端同一个 zod schema（bookingRulesSchema），错误显示在对应字段旁；
 * 保存时服务端还会再校验一次。
 */
export function BookingRulesForm({
  initial,
  action,
}: {
  initial: Required<BookingRules>;
  action: (rules: BookingRulesInput) => Promise<SaveRulesResult>;
}) {
  const t = useTranslations("BookingRules");
  const [values, setValues] = useState(() => toValues(initial));
  const [saved, setSaved] = useState(() => JSON.stringify(toValues(initial)));
  const [pending, startTransition] = useTransition();

  const parsed = useMemo(() => bookingRulesSchema.safeParse(toNumbers(values)), [values]);
  const errors = useMemo(() => {
    const map = new Map<RuleField, string>();
    if (parsed.success) return map;
    for (const issue of parsed.error.issues) {
      const field = issue.path[0] as RuleField;
      if (map.has(field)) continue;
      const { min, max } = RULE_LIMITS[field];
      map.set(field, issue.code === "custom" ? t("errors.partyOrder") : t("errors.range", { min, max }));
    }
    return map;
  }, [parsed, t]);

  const dirty = JSON.stringify(values) !== saved;
  const hold = parsed.success ? parsed.data.durationMinutes + parsed.data.turnoverMinutes : null;

  const save = () =>
    startTransition(async () => {
      if (!parsed.success) return;
      try {
        const result = await action(parsed.data);
        if (result.ok) {
          setSaved(JSON.stringify(values));
          toast.success(t("saved"));
        } else toast.error(t("errors.rejected"));
      } catch {
        toast.error(t("errors.failed"));
      }
    });

  const field = (name: RuleField, unit: string) => (
    <FormField id={name} label={t(`fields.${name}`)} hint={t(`hints.${name}`)} error={errors.get(name)} className="max-w-sm">
      <div className="flex items-center gap-2">
        <Input
          id={name}
          inputMode="numeric"
          autoComplete="off"
          value={values[name]}
          aria-invalid={errors.has(name) ? true : undefined}
          onChange={(e) => setValues((v) => ({ ...v, [name]: e.target.value }))}
          className="h-10 w-28 tabular-nums"
        />
        <span className="text-sm text-muted-foreground">{unit}</span>
      </div>
    </FormField>
  );

  return (
    <div className="space-y-8">
      <FormSection title={t("sections.timing")} description={t("sections.timingHint")}>
        {field("slotMinutes", t("units.minutes"))}
        {field("durationMinutes", t("units.minutes"))}
        {field("turnoverMinutes", t("units.minutes"))}
        {hold !== null && <p className="text-sm text-muted-foreground">{t("holdSummary", { minutes: hold })}</p>}
      </FormSection>

      <FormSection title={t("sections.window")} description={t("sections.windowHint")}>
        {field("minLeadMinutes", t("units.minutes"))}
        {field("maxDaysAhead", t("units.days"))}
      </FormSection>

      <FormSection title={t("sections.party")} description={t("sections.partyHint")}>
        {field("minParty", t("units.guests"))}
        {field("maxParty", t("units.guests"))}
      </FormSection>

      <div className="flex flex-wrap items-center justify-end gap-3 border-t pt-5">
        {errors.size > 0 && <span className="text-sm text-destructive">{t("fixFirst")}</span>}
        <Button className="h-10 min-w-28" disabled={!dirty || errors.size > 0 || pending} onClick={save}>
          {pending ? t("saving") : t("save")}
        </Button>
      </div>
    </div>
  );
}
