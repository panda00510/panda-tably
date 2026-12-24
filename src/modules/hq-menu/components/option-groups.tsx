"use client";

import { Plus, Trash2, X } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { FormField, FormSection } from "@/components/form-section";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { languageName, type LocalizedText } from "@/i18n/localized-text";
import type { Locale } from "@/i18n/routing";

type DraftOption = { key: string; id?: string; name: LocalizedText; price: string };
export type DraftGroup = { key: string; id?: string; name: LocalizedText; minSelect: number; maxSelect: number; options: DraftOption[] };

let seq = 0;
export const newKey = () => `k${++seq}`;
const emptyOption = (): DraftOption => ({ key: newKey(), name: {}, price: "0" });

/** 菜品编辑器的「选项组」一节。状态留在编辑器里：保存、脏检查、缺译计数都要用。 */
export function OptionGroups({
  uid,
  lang,
  locales,
  symbol,
  groups,
  setGroups,
  err,
}: {
  uid: string;
  lang: Locale;
  locales: Locale[];
  symbol: string;
  groups: DraftGroup[];
  setGroups: React.Dispatch<React.SetStateAction<DraftGroup[]>>;
  err: (path: string) => boolean;
}) {
  const t = useTranslations("ItemEditor");
  const ui = useLocale();

  const updateGroup = (gi: number, patch: Partial<DraftGroup>) =>
    setGroups((gs) => gs.map((g, i) => (i === gi ? { ...g, ...patch } : g)));
  const updateOption = (gi: number, oi: number, patch: Partial<DraftOption>) =>
    setGroups((gs) =>
      gs.map((g, i) => (i === gi ? { ...g, options: g.options.map((o, j) => (j === oi ? { ...o, ...patch } : o)) } : g)),
    );

  return (
    <FormSection title={t("options")} description={t("optionsHint")}>
      {groups.length === 0 && <p className="text-sm text-muted-foreground">{t("noOptions")}</p>}
      {groups.map((g, gi) => (
        <fieldset key={g.key} className="space-y-4 rounded-lg border p-3 sm:p-4">
          <legend className="sr-only">{g.name[lang] || t("groupFallback", { n: gi + 1 })}</legend>
          <div className="flex items-start gap-2">
            <FormField
              id={`${uid}-g${g.key}`}
              label={t("groupNameIn", { language: languageName(lang, ui) })}
              error={err(`optionGroups.${gi}.name`) && t("errors.groupName")}
              className="min-w-0 flex-1"
            >
              <Input
                id={`${uid}-g${g.key}`}
                lang={lang}
                value={g.name[lang] ?? ""}
                onChange={(e) => updateGroup(gi, { name: { ...g.name, [lang]: e.target.value } })}
                placeholder={lang === locales[0] ? t("groupPlaceholder") : g.name[locales[0]!]}
                maxLength={60}
                aria-invalid={err(`optionGroups.${gi}.name`) || undefined}
                className="h-11"
              />
            </FormField>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="mt-5 size-11 shrink-0 text-muted-foreground"
              aria-label={t("removeGroup")}
              title={t("removeGroup")}
              onClick={() => setGroups((gs) => gs.filter((_, i) => i !== gi))}
            >
              <Trash2 />
            </Button>
          </div>

          <div className="flex flex-wrap items-end gap-3">
            <PickCount
              id={`${uid}-min${g.key}`}
              label={t("minSelect")}
              value={g.minSelect}
              min={0}
              onChange={(minSelect) => updateGroup(gi, { minSelect })}
              invalid={err(`optionGroups.${gi}.minSelect`)}
            />
            <PickCount
              id={`${uid}-max${g.key}`}
              label={t("maxSelect")}
              value={g.maxSelect}
              min={1}
              onChange={(maxSelect) => updateGroup(gi, { maxSelect })}
              invalid={err(`optionGroups.${gi}.maxSelect`)}
            />
            {/* 至少 > 至多时规则自相矛盾，不显示说明，只显示下面的错误 */}
            <p className="pb-3 text-sm text-muted-foreground">
              {g.minSelect > g.maxSelect
                ? null
                : g.minSelect === 0
                ? t("ruleOptional", { max: g.maxSelect })
                : g.minSelect === g.maxSelect
                  ? t("ruleExact", { count: g.minSelect })
                  : t("ruleRange", { min: g.minSelect, max: g.maxSelect })}
            </p>
          </div>
          {err(`optionGroups.${gi}.minSelect`) && <p className="text-sm text-destructive">{t("errors.minSelect")}</p>}
          {err(`optionGroups.${gi}.maxSelect`) && <p className="text-sm text-destructive">{t("errors.maxSelect")}</p>}

          <div className="space-y-2">
            <div className="grid grid-cols-[1fr_6.5rem_2.75rem] gap-2 text-sm font-medium">
              <span>{t("optionNameIn", { language: languageName(lang, ui) })}</span>
              <span>{t("extraCharge")}</span>
            </div>
            {g.options.map((o, oi) => {
              const path = `optionGroups.${gi}.options.${oi}`;
              return (
                <div key={o.key} className="space-y-1">
                  <div className="grid grid-cols-[1fr_6.5rem_2.75rem] items-center gap-2">
                    <Input
                      lang={lang}
                      aria-label={t("optionNameIn", { language: languageName(lang, ui) })}
                      value={o.name[lang] ?? ""}
                      onChange={(e) => updateOption(gi, oi, { name: { ...o.name, [lang]: e.target.value } })}
                      placeholder={lang === locales[0] ? undefined : o.name[locales[0]!]}
                      maxLength={60}
                      aria-invalid={err(`${path}.name`) || undefined}
                      className="h-11 min-w-0"
                    />
                    <MoneyInput
                      symbol={`+${symbol}`}
                      aria-label={t("extraCharge")}
                      value={o.price}
                      onChange={(price) => updateOption(gi, oi, { price })}
                      invalid={err(`${path}.priceDeltaCents`)}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-11 text-muted-foreground"
                      aria-label={t("removeOption")}
                      title={t("removeOption")}
                      disabled={g.options.length === 1}
                      onClick={() => updateGroup(gi, { options: g.options.filter((_, j) => j !== oi) })}
                    >
                      <X />
                    </Button>
                  </div>
                  {err(`${path}.name`) && <p className="text-sm text-destructive">{t("errors.optionName")}</p>}
                  {err(`${path}.priceDeltaCents`) && <p className="text-sm text-destructive">{t("errors.optionPrice")}</p>}
                </div>
              );
            })}
            {err(`optionGroups.${gi}.options`) && (
              <p data-invalid="true" tabIndex={-1} className="text-sm text-destructive outline-none">
                {t("errors.noOptions")}
              </p>
            )}
            <Button
              type="button"
              variant="ghost"
              className="h-11"
              disabled={g.options.length >= 30}
              onClick={() => updateGroup(gi, { options: [...g.options, emptyOption()] })}
            >
              <Plus aria-hidden />
              {t("addOption")}
            </Button>
          </div>
        </fieldset>
      ))}
      <Button
        type="button"
        variant="outline"
        className="h-11"
        disabled={groups.length >= 10}
        onClick={() =>
          setGroups((gs) => [...gs, { key: newKey(), name: {}, minSelect: 1, maxSelect: 1, options: [emptyOption(), emptyOption()] }])
        }
      >
        <Plus aria-hidden />
        {t("addGroup")}
      </Button>
    </FormSection>
  );
}

export function MoneyInput({
  symbol,
  value,
  onChange,
  invalid,
  ...rest
}: { symbol: string; value: string; onChange: (v: string) => void; invalid: boolean } & Omit<
  React.ComponentProps<"input">,
  "value" | "onChange"
>) {
  return (
    <div className="relative">
      <span aria-hidden className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-muted-foreground">
        {symbol}
      </span>
      <Input
        {...rest}
        inputMode="decimal"
        autoComplete="off"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={invalid || undefined}
        style={{ paddingLeft: `calc(${symbol.length}ch + 1rem)` }}
        className="h-11 text-right tabular-nums"
      />
    </div>
  );
}

function PickCount({
  id,
  label,
  value,
  min,
  onChange,
  invalid,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  onChange: (v: number) => void;
  invalid: boolean;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type="number"
        inputMode="numeric"
        min={min}
        max={20}
        value={value}
        onChange={(e) => onChange(Math.max(min, Math.min(20, Math.trunc(Number(e.target.value) || 0))))}
        aria-invalid={invalid || undefined}
        className="h-11 w-20 tabular-nums"
      />
    </div>
  );
}
