"use client";

import { useLocale, useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { languageName, type LocalizedText } from "@/i18n/localized-text";
import type { Locale } from "@/i18n/routing";
import type { TablesActionResult } from "../form-errors";

/** 区域名称表单（新建 / 改名共用）：每个启用语种一个输入框，默认语种必填。 */
export function AreaNameForm({
  locales,
  initial = {},
  submitLabel,
  onSubmit,
  onClose,
}: {
  locales: Locale[];
  initial?: LocalizedText;
  submitLabel: string;
  onSubmit: (name: LocalizedText) => Promise<TablesActionResult>;
  onClose: () => void;
}) {
  const t = useTranslations("TablesEditor");
  const ui = useLocale();
  const id = useId();
  const [name, setName] = useState<LocalizedText>(initial);
  const [invalid, setInvalid] = useState(false);
  const [pending, startTransition] = useTransition();

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    startTransition(async () => {
      const result = await onSubmit(name).catch(() => null);
      if (result?.ok) {
        toast.success(t("areaSaved"));
        onClose();
      } else if (result && !result.ok && result.error === "invalid") setInvalid(true);
      else toast.error(t("errors.failed"));
    });
  };

  return (
    <form onSubmit={submit} onKeyDown={(e) => e.key === "Escape" && onClose()} className="w-full space-y-3" noValidate>
      <div className="grid gap-3 sm:grid-cols-2">
        {locales.map((l, i) => (
          <div key={l} className="space-y-1.5">
            <Label htmlFor={`${id}-${l}`}>{t("areaNameIn", { language: languageName(l, ui) })}</Label>
            <Input
              id={`${id}-${l}`}
              lang={l}
              autoFocus={i === 0}
              value={name[l] ?? ""}
              onChange={(e) => setName({ ...name, [l]: e.target.value })}
              aria-invalid={invalid || undefined}
              maxLength={60}
              className="h-11 bg-background"
            />
          </div>
        ))}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {invalid && <p className="mr-auto text-sm text-destructive">{t("errors.areaName")}</p>}
        <Button type="button" variant="ghost" className="h-11" onClick={onClose}>
          {t("cancel")}
        </Button>
        <Button type="submit" disabled={pending} className="h-11 min-w-20">
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
