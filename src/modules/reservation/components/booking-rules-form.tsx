"use client";

import { useFormatter, useTranslations } from "next-intl";
import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { FormField, FormSection } from "@/components/form-section";
import { SaveBar } from "@/components/save-bar";
import { Input } from "@/components/ui/input";
import { formatDuration } from "@/lib/duration";
import type { BookingRules } from "../availability";
import { bookingRulesSchema, RULE_FIELDS, RULE_LIMITS, type BookingRulesInput, type RuleField } from "../rules";

export type SaveRulesResult = { ok: true } | { ok: false; error: "invalid" };

type Values = Record<RuleField, string>;
const toValues = (r: Required<BookingRules>): Values => Object.fromEntries(RULE_FIELDS.map((f) => [f, String(r[f])])) as Values;
const toNumbers = (v: Values) => Object.fromEntries(RULE_FIELDS.map((f) => [f, v[f].trim() === "" ? NaN : Number(v[f])]));

/**
 * 订座规则表单。校验用的是服务端同一个 zod schema（bookingRulesSchema），错误显示在对应字段旁；
 * 保存时服务端还会再校验一次。reviewed = false：默认值还没人确认过，不改也能保存（开店清单的一步）。
 */
export function BookingRulesForm({
  initial,
  reviewed = true,
  action,
}: {
  initial: Required<BookingRules>;
  reviewed?: boolean;
  action: (rules: BookingRulesInput) => Promise<SaveRulesResult>;
}) {
  const t = useTranslations("BookingRules");
  const [values, setValues] = useState(() => toValues(initial));
  const [saved, setSaved] = useState(() => JSON.stringify(toValues(initial)));
  const [confirmed, setConfirmed] = useState(reviewed);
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

  const changed = JSON.stringify(values) !== saved;

  const save = () =>
    startTransition(async () => {
      if (!parsed.success) return;
      try {
        const result = await action(parsed.data);
        if (result.ok) {
          setSaved(JSON.stringify(values));
          setConfirmed(true);
          toast.success(t("saved"));
        } else toast.error(t("errors.rejected"));
      } catch {
        toast.error(t("errors.failed"));
      }
    });

  const field = (name: RuleField, unit: string) => (
    <FormField id={name} label={t(`fields.${name}`)} hint={t(`hints.${name}`)} error={errors.get(name)} unit={unit}>
      <Input
        id={name}
        inputMode="numeric"
        autoComplete="off"
        value={values[name]}
        aria-invalid={errors.has(name) ? true : undefined}
        onChange={(e) => setValues((v) => ({ ...v, [name]: e.target.value }))}
        className="h-10 w-28 tabular-nums"
      />
    </FormField>
  );
  // 字段说明长短不一：窄屏一列，有地方时两三列排开。
  const grid = "grid gap-x-6 gap-y-4 sm:grid-cols-2";

  return (
    <div data-settings-form className="space-y-6">
      {!confirmed && (
        <p role="status" className="rounded-lg border border-status-dining/40 bg-status-dining-soft px-4 py-3 text-sm text-status-dining-foreground">
          {t("unconfirmed")}
        </p>
      )}

      {parsed.success && <Preview rules={parsed.data} />}

      <FormSection wide title={t("sections.timing")} description={t("sections.timingHint")}>
        <div className={grid}>
          {field("slotMinutes", t("units.minutes"))}
          {field("durationMinutes", t("units.minutes"))}
          {field("turnoverMinutes", t("units.minutes"))}
        </div>
      </FormSection>

      <FormSection wide title={t("sections.window")} description={t("sections.windowHint")}>
        <div className={grid}>
          {field("minLeadMinutes", t("units.minutes"))}
          {field("maxDaysAhead", t("units.days"))}
        </div>
      </FormSection>

      <FormSection wide title={t("sections.party")} description={t("sections.partyHint")}>
        <div className={grid}>
          {field("minParty", t("units.guests"))}
          {field("maxParty", t("units.guests"))}
        </div>
      </FormSection>

      <SaveBar
        dirty={changed || !confirmed}
        changed={changed}
        unconfirmed={!confirmed}
        pending={pending}
        problems={errors.size}
        label={confirmed ? t("save") : t("confirmDefaults")}
        onSave={save}
        onDiscard={() => setValues(JSON.parse(saved) as Values)}
      />
    </div>
  );
}

// 举例用的固定时间：18:00 开门，19:00 的预订。
const at = (minutes: number) => new Date(Date.UTC(2024, 0, 1, 0, minutes));
const OPEN = 18 * 60;
const BOOKED = 19 * 60;

/** 按当前填的数字，用大白话说一遍效果。 */
function Preview({ rules }: { rules: BookingRulesInput }) {
  const t = useTranslations("BookingRules.preview");
  const duration = useTranslations("Duration");
  const format = useFormatter();
  const time = (m: number) => format.dateTime(at(m), "time", { timeZone: "UTC" });
  const slots = [0, 1, 2].map((i) => time(OPEN + i * rules.slotMinutes));

  return (
    <section aria-labelledby="rules-preview" className="rounded-2xl border border-primary/20 bg-brand-soft/60 p-5">
      <h2 id="rules-preview" className="text-sm font-semibold tracking-tight">
        {t("title")}
      </h2>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">
        <li>{t("hold", { start: time(BOOKED), end: time(BOOKED + rules.durationMinutes), free: time(BOOKED + rules.durationMinutes + rules.turnoverMinutes) })}</li>
        <li>{t("slots", { open: time(OPEN), first: slots[0]!, second: slots[1]!, third: slots[2]! })}</li>
        <li>{rules.minLeadMinutes === 0 ? t("noLead") : t("lead", { duration: formatDuration(duration, rules.minLeadMinutes) })}</li>
        <li>{t("ahead", { days: rules.maxDaysAhead })}</li>
        <li>{t("party", { min: rules.minParty, max: rules.maxParty })}</li>
      </ul>
    </section>
  );
}
