"use client";

import { DoorClosed, RefreshCw, Armchair } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";

/**
 * 扫码后没法点单时的友好页：桌还没开台 / 码失效（not_open）、点单中途被关台（closed）、请求太频繁（busy）。
 * 不区分「码不存在」和「桌没开台」，不向陌生人透露哪些码有效。
 */
export function NotSeated({ variant }: { variant: "not_open" | "closed" | "busy" }) {
  const t = useTranslations("Guest.notSeated");
  const router = useRouter();
  const Icon = variant === "closed" ? DoorClosed : Armchair;
  return (
    <div className="mx-auto flex max-w-md flex-col items-center px-6 py-20 text-center">
      <div className="flex size-16 items-center justify-center rounded-3xl bg-brand-soft text-brand">
        <Icon aria-hidden className="size-8" />
      </div>
      <h1 className="mt-6 text-xl font-semibold tracking-tight text-balance">{t(`${variant}.title`)}</h1>
      <p className="mt-2 text-muted-foreground text-pretty">{t(`${variant}.body`)}</p>
      <Button type="button" size="lg" variant="outline" onClick={() => router.refresh()} className="mt-7 h-auto min-h-12 max-w-full gap-2 rounded-xl px-5 py-2 text-base whitespace-normal">
        <RefreshCw aria-hidden />
        {t("retry")}
      </Button>
    </div>
  );
}
