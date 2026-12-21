"use client";

import { TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";

/** 食客页（订座、扫码点单）出错时的兜底：保留页头，居中显示可重试的提示，大按钮、不出现技术细节。 */
export function GuestErrorView({ error, retry }: { error: unknown; retry: () => void }) {
  const t = useTranslations("GuestError");
  useEffect(() => console.error(error), [error]);
  return (
    <div role="alert" className="mx-auto flex max-w-md flex-col items-center px-6 py-16 text-center sm:py-24">
      <div className="flex size-16 items-center justify-center rounded-3xl bg-destructive/10 text-destructive">
        <TriangleAlert aria-hidden className="size-8" />
      </div>
      <h1 className="mt-6 text-xl font-semibold tracking-tight text-balance">{t("title")}</h1>
      <p className="mt-2 text-muted-foreground text-pretty">{t("body")}</p>
      <Button type="button" size="lg" onClick={() => retry()} className="mt-7 h-auto min-h-12 max-w-full rounded-xl px-6 py-2 text-base whitespace-normal">
        {t("retry")}
      </Button>
    </div>
  );
}
