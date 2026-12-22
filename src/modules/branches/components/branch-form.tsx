"use client";

import { useLocale, useTranslations } from "next-intl";
import { useActionState, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { FormField, FormSection } from "@/components/form-section";
import { SaveBar } from "@/components/save-bar";
import { focusFirstInvalid } from "@/components/unsaved";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Link } from "@/i18n/navigation";
import { languageName, type LocalizedText } from "@/i18n/localized-text";
import type { Locale } from "@/i18n/routing";
import type { BranchField, BranchFormState } from "../form-state";

export type BranchFormInitial = {
  slug: string;
  name: LocalizedText;
  address: LocalizedText;
  phone: string | null;
  timezone: string;
};

type Props = {
  mode: "create" | "edit";
  initial: BranchFormInitial;
  locales: Locale[]; // 品牌启用的语种，默认语种在前
  timeZones: string[]; // 由服务端给，避免服务端和浏览器的时区列表不一致导致水合报错
  action: (prev: BranchFormState, form: FormData) => Promise<BranchFormState>;
  cancelHref: string;
  /** 新建时可以从哪家现有门店复制营业时段、订座规则和税费。 */
  copySources?: { id: number; name: string }[];
};

/** 门店资料表单（总部新建 / 编辑门店）。 */
export function BranchForm({ mode, initial, locales, timeZones, action, cancelHref, copySources = [] }: Props) {
  const t = useTranslations("BranchForm");
  const uiLocale = useLocale();
  const [state, formAction, pending] = useActionState(action, {});

  const form = useRef<HTMLFormElement>(null);
  // 表单是非受控的：记下最后一次输入时的值，和「上次保存的值」一比就知道有没有改动。
  const [typed, setTyped] = useState<Record<string, string> | null>(null);
  const stored: Record<string, string> = {
    slug: initial.slug,
    phone: initial.phone ?? "",
    timezone: initial.timezone,
    ...Object.fromEntries(locales.flatMap((l) => [[`name.${l}`, initial.name[l] ?? ""], [`address.${l}`, initial.address[l] ?? ""]])),
  };
  const base = state.savedAt ? state.values! : stored;
  const changed = typed !== null && Object.entries(typed).some(([k, v]) => v !== (base[k] ?? ""));

  useEffect(() => {
    if (state.savedAt) toast.success(t("saved"));
  }, [state.savedAt, t]);
  useEffect(() => {
    if (state.fieldErrors) focusFirstInvalid(form.current);
  }, [state.fieldErrors]);

  const track = () => {
    const fields = [...new FormData(form.current!)].filter(([k]) => !k.startsWith("$") && k !== "copyFrom");
    setTyped(Object.fromEntries(fields.map(([k, v]) => [k, String(v)])));
  };
  const discard = () => {
    for (const [k, v] of Object.entries(base)) {
      const el = form.current?.elements.namedItem(k);
      if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement) el.value = v;
    }
    setTyped(null);
  };

  const value = (key: string, fallback: string | null | undefined) => state.values?.[key] ?? fallback ?? "";
  const error = (field: BranchField) => state.fieldErrors?.[field];
  const errorText = (field: BranchField) =>
    error(field) && (error(field) === "taken" ? t("errors.slugTaken") : t(`errors.${field}`));

  return (
    <form ref={form} action={formAction} onInput={track} data-settings-form className="space-y-6" noValidate>
      <FormSection wide title={t("basics")} description={t("basicsHint")}>
        {mode === "create" ? (
          <FormField id="slug" label={t("slug")} hint={t("slugHint")} error={errorText("slug")}>
            <Input
              id="slug"
              name="slug"
              required
              autoComplete="off"
              spellCheck={false}
              placeholder="orchard-road"
              defaultValue={value("slug", initial.slug)}
              aria-invalid={error("slug") ? true : undefined}
              className="h-10 font-mono"
            />
          </FormField>
        ) : (
          <div className="space-y-1.5">
            <p className="text-sm font-medium">{t("slug")}</p>
            <p className="font-mono text-sm">{initial.slug}</p>
            <p className="text-sm text-muted-foreground">{t("slugLocked")}</p>
          </div>
        )}
        <div className="grid gap-4 md:grid-cols-2">
          {locales.map((l, i) => (
            <FormField
              key={l}
              id={`name-${l}`}
              label={t("nameIn", { language: languageName(l, uiLocale) })}
              hint={i === 0 ? t("nameDefaultHint") : t("nameOtherHint")}
              error={i === 0 ? errorText("name") : undefined}
            >
              <Input
                id={`name-${l}`}
                name={`name.${l}`}
                lang={l}
                defaultValue={value(`name.${l}`, initial.name[l])}
                aria-invalid={i === 0 && error("name") ? true : undefined}
                className="h-10"
              />
            </FormField>
          ))}
        </div>
      </FormSection>

      <FormSection wide title={t("contact")} description={t("contactHint")}>
        <div className="grid gap-4 md:grid-cols-2">
          {locales.map((l) => (
            <FormField key={l} id={`address-${l}`} label={t("addressIn", { language: languageName(l, uiLocale) })} >
              <Input
                id={`address-${l}`}
                name={`address.${l}`}
                lang={l}
                defaultValue={value(`address.${l}`, initial.address[l])}
                className="h-10"
              />
            </FormField>
          ))}
        </div>
        {error("address") && (
          <p role="alert" className="text-sm text-destructive">
            {t("errors.address")}
          </p>
        )}
        <FormField id="phone" label={t("phone")} hint={t("phoneHint")} error={errorText("phone")} className="max-w-xs">
          <Input
            id="phone"
            name="phone"
            type="tel"
            inputMode="tel"
            autoComplete="off"
            placeholder="+65 6123 4567"
            defaultValue={value("phone", initial.phone)}
            aria-invalid={error("phone") ? true : undefined}
            className="h-10"
          />
        </FormField>
      </FormSection>

      <FormSection wide title={t("location")} description={t("locationHint")}>
        <FormField id="timezone" label={t("timezone")} hint={t("timezoneHint")} error={errorText("timezone")} className="max-w-xs">
          <select
            id="timezone"
            name="timezone"
            defaultValue={value("timezone", initial.timezone)}
            aria-invalid={error("timezone") ? true : undefined}
            className={selectClass}
          >
            {timeZones.map((tz) => (
              <option key={tz} value={tz}>
                {tz.replaceAll("_", " ")}
              </option>
            ))}
          </select>
        </FormField>
      </FormSection>

      {mode === "create" && copySources.length > 0 && (
        <FormSection wide title={t("copyTitle")} description={t("copyHint")}>
          <FormField id="copyFrom" label={t("copyFrom")} className="max-w-sm">
            <select id="copyFrom" name="copyFrom" defaultValue="" className={selectClass}>
              <option value="">{t("copyNone")}</option>
              {copySources.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </FormField>
        </FormSection>
      )}

      {mode === "create" ? (
        <SaveBar
          dirty
          changed={changed}
          pending={pending}
          label={t("create")}
          cancel={
            <Button variant="ghost" nativeButton={false} render={<Link href={cancelHref} />} className="h-10">
              {t("cancel")}
            </Button>
          }
        />
      ) : (
        <SaveBar dirty={changed} pending={pending} label={t("save")} onDiscard={discard} />
      )}
    </form>
  );
}

const selectClass =
  "h-10 w-full rounded-lg border border-input bg-background px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive";
