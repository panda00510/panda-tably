"use client";

import { Armchair, ArrowRightLeft, Check } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { GuestQuote } from "../guest-types";
import { Totals } from "./totals";

// 这台手机最近在这张桌点过单：记下会话凭据，结账后刷新页面还能看到「谢谢光临」和实收。
const storageKey = (token: string) => `pt:visit:${token}`;

export function rememberVisit(token: string, sessionKey: string) {
  try {
    localStorage.setItem(storageKey(token), sessionKey);
  } catch {
    /* 隐私模式：只是刷新后看不到实收 */
  }
}

const never = () => () => {};
/** undefined = 还不知道（服务端渲染和水合时）；null = 没记过，或读不到 localStorage。 */
export const useRememberedVisit = (token: string | undefined): string | null | undefined =>
  useSyncExternalStore<string | null | undefined>(
    never,
    () => {
      try {
        return token ? localStorage.getItem(storageKey(token)) : null;
      } catch {
        return null;
      }
    },
    () => undefined,
  );

/** 这台手机记得的是这张桌上一拨的用餐（D46）：点一下确认才进点单页，免得回收后重载的旧标签页直接点到别人桌上。 */
export function NewVisit({ onEnter }: { onEnter: () => void }) {
  const t = useTranslations("Guest.newVisit");
  return (
    <div className="mx-auto flex max-w-sm flex-col items-center px-6 py-14 text-center">
      <div className="flex size-16 items-center justify-center rounded-full bg-brand-soft text-brand">
        <Armchair aria-hidden className="size-8" />
      </div>
      <h1 className="mt-6 font-display text-2xl font-semibold tracking-tight text-balance">{t("title")}</h1>
      <p className="mt-2 text-muted-foreground text-pretty">{t("body")}</p>
      <Button type="button" size="lg" onClick={onEnter} className="mt-7 h-auto min-h-12 max-w-full rounded-xl px-5 py-2 text-base whitespace-normal">
        {t("enter")}
      </Button>
    </div>
  );
}

/**
 * 这一餐结束了：感谢 + 实收。换了桌（D41）则只说换到哪桌、请扫那桌的码。
 * 两种都没有任何点单按钮。查不到（超过半天）时显示 fallback。
 */
export function VisitEnded({ token, sessionKey, fallback }: { token: string; sessionKey: string; fallback?: ReactNode }) {
  const t = useTranslations("Guest.ended");
  const tMoved = useTranslations("Guest.moved");
  // undefined = 加载中；null = 查不到这一餐；paid 为 null = 没收款就关台了
  const [visit, setVisit] = useState<{ paid: GuestQuote | null } | { movedTo: string } | null | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    fetch(`/api/t/${encodeURIComponent(token)}/receipt?s=${encodeURIComponent(sessionKey)}`, { cache: "no-store" })
      .then(async (res) => {
        if (res.status === 404) return live && setVisit(null);
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as { paid: GuestQuote | null } | { movedTo: string };
        if (live) setVisit(data);
      })
      .catch(() => {
        if (live) timer = setTimeout(() => setAttempt((a) => a + 1), 3000);
      });
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [token, sessionKey, attempt]);

  if (visit === null && fallback) return fallback;
  // 结果回来前不知道是结束了还是换桌了，先放骨架；重试过一次还连不上，就按结束页显示，不永远停在骨架。
  if (visit === undefined && attempt < 2)
    return (
      <div aria-busy className="mx-auto flex max-w-sm flex-col items-center px-6 py-14">
        <Skeleton className="size-16 rounded-full" />
        <Skeleton className="mt-6 h-8 w-48" />
        <Skeleton className="mt-3 h-5 w-full" />
        <Skeleton className="mt-7 h-32 w-full rounded-2xl" />
      </div>
    );
  if (visit && "movedTo" in visit)
    return (
      <div className="mx-auto flex max-w-sm flex-col items-center px-6 py-14 text-center">
        <div className="flex size-16 items-center justify-center rounded-full bg-brand-soft text-brand">
          <ArrowRightLeft aria-hidden className="size-8" />
        </div>
        <h1 className="mt-6 font-display text-2xl font-semibold tracking-tight text-balance">{tMoved("title", { code: visit.movedTo })}</h1>
        <p className="mt-2 text-muted-foreground text-pretty">{tMoved("body")}</p>
      </div>
    );
  return (
    <div className="mx-auto flex max-w-sm flex-col items-center px-6 py-14 text-center">
      <div className="flex size-16 items-center justify-center rounded-full bg-brand-soft text-brand animate-in zoom-in-75 motion-reduce:animate-none">
        <Check aria-hidden className="size-8" strokeWidth={2.5} />
      </div>
      <h1 className="mt-6 font-display text-2xl font-semibold tracking-tight text-balance">{t("title")}</h1>
      <p className="mt-2 text-muted-foreground text-pretty">{t("body")}</p>
      {visit === undefined ? (
        <Skeleton className="mt-7 h-32 w-full rounded-2xl" />
      ) : (
        visit?.paid && (
          <section aria-label={t("paid")} className="mt-7 w-full rounded-2xl border bg-card p-4 text-left shadow-xs">
            <Totals subtotalCents={visit.paid.subtotalCents} quote={visit.paid} totalLabel={t("paid")} />
          </section>
        )
      )}
    </div>
  );
}
