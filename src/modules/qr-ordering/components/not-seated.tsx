"use client";

import { DoorClosed, RefreshCw, Armchair } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { useRememberedVisit, VisitEnded } from "./visit-ended";

/** 客人常常先坐下扫码、员工后开台：每隔这么久自己看一次，开台后直接进菜单，不用重新扫码。 */
const RECHECK_MS = 5_000;

/**
 * 扫码后没法点单时的友好页：桌还没开台 / 码失效（not_open）、请求太频繁（busy）。
 * 不区分「码不存在」和「桌没开台」，不向陌生人透露哪些码有效。
 * 这台手机刚在这张桌吃过（给了 token 且记得会话）→ 换成结束页（谢谢 + 实收）。
 */
export function NotSeated({ variant, token }: { variant: "not_open" | "busy"; token?: string }) {
  const visit = useRememberedVisit(token);
  const plain = <Plain variant={variant} />;
  return token && visit ? <VisitEnded token={token} sessionKey={visit} fallback={plain} /> : plain;
}

function Plain({ variant }: { variant: "not_open" | "busy" }) {
  const t = useTranslations("Guest.notSeated");
  const router = useRouter();
  useEffect(() => {
    if (variant !== "not_open") return;
    const timer = setInterval(() => document.visibilityState === "visible" && router.refresh(), RECHECK_MS);
    return () => clearInterval(timer);
  }, [variant, router]);
  const Icon = variant === "busy" ? DoorClosed : Armchair;
  return (
    <div className="mx-auto flex max-w-md flex-col items-center px-6 py-20 text-center">
      <div className="flex size-16 items-center justify-center rounded-2xl bg-brand-soft text-brand">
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
