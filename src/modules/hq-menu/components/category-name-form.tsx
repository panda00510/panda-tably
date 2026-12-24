"use client";

import { useLocale, useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { languageName, type LocalizedText } from "@/i18n/localized-text";
import type { Locale } from "@/i18n/routing";
import type { MenuActionResult } from "../form-errors";

type Props = {
  locales: Locale[];
  initial?: LocalizedText;
  submitLabel: string;
  onSubmit: (name: LocalizedText) => Promise<MenuActionResult>;
  onClose: () => void;
};

/** 分类名称表单（新建 / 改名共用）：每个启用语种一个输入框，至少填一个。 */
export function CategoryNameForm({ locales, initial = {}, submitLabel, onSubmit, onClose }: Props) {
  const t = useTranslations("HqMenu");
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
        toast.success(t("categorySaved"));
        onClose();
      } else if (result?.error === "invalid") setInvalid(true);
      else toast.error(t("failed"));
    });
  };

  return (
    <form onSubmit={submit} onKeyDown={(e) => e.key === "Escape" && onClose()} className="w-full space-y-3" noValidate>
      <div className="grid gap-3 sm:grid-cols-2">
        {locales.map((l, i) => (
          <div key={l} className="space-y-1.5">
            <Label htmlFor={`${id}-${l}`}>{t("categoryNameIn", { language: languageName(l, ui) })}</Label>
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
        {invalid && <p className="mr-auto text-sm text-destructive">{t("errors.categoryName")}</p>}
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
