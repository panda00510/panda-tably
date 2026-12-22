"use client";

import { Check } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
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
export const useRememberedVisit = (token: string | undefined) =>
  useSyncExternalStore(
    never,
    () => {
      try {
        return token ? localStorage.getItem(storageKey(token)) : null;
      } catch {
        return null;
      }
    },
    () => null,
  );

/** 这一餐结束了：感谢 + 实收。没有任何点单按钮。查不到（超过半天、换过桌）时显示 fallback。 */
export function VisitEnded({ token, sessionKey, fallback }: { token: string; sessionKey: string; fallback?: ReactNode }) {
  const t = useTranslations("Guest.ended");
  // undefined = 加载中；null = 查不到这一餐；paid 为 null = 没收款就关台了
  const [visit, setVisit] = useState<{ paid: GuestQuote | null } | null | undefined>(undefined);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    fetch(`/api/t/${encodeURIComponent(token)}/receipt?s=${encodeURIComponent(sessionKey)}`, { cache: "no-store" })
      .then(async (res) => {
        if (res.status === 404) return live && setVisit(null);
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as { paid: GuestQuote | null };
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
