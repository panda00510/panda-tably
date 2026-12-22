"use client";

import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import type { GuestQuote } from "../guest-types";
import { useMoney } from "./use-money";

const ZERO: GuestQuote = { subtotalCents: 0, charges: [], totalCents: 0 };

/**
 * 问服务端「这个小计含税费多少」（和结账同一套规则，界面不自己算税）。
 * undefined = 还在问（网络不好就过 3 秒再问），null = 门店没配税费。小计变了、旧答案立刻作废，不会新旧数字混在一起。
 */
export function useQuote(token: string, cents: number): GuestQuote | null | undefined {
  const [result, setResult] = useState<{ cents: number; quote: GuestQuote | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (cents <= 0) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    fetch(`/api/t/${encodeURIComponent(token)}/quote?cents=${cents}`, { cache: "no-store" })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        const { quote } = (await res.json()) as { quote: GuestQuote | null };
        if (live) setResult({ cents, quote });
      })
      .catch(() => {
        if (live) timer = setTimeout(() => setAttempt((a) => a + 1), 3000);
      });
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [token, cents, attempt]);
  // 全退光了（D34）：不用问，就是 0。
  if (cents === 0) return ZERO;
  return result?.cents === cents ? result.quote : undefined;
}

/** 小计、服务费、GST、合计。quote 还没回来时合计处是占位条。 */
export function Totals({ subtotalCents, quote, totalLabel }: { subtotalCents: number; quote: GuestQuote | null | undefined; totalLabel: string }) {
  const t = useTranslations("Guest");
  const money = useMoney();
  return (
    <dl className="space-y-1 text-sm">
      <Row label={t("subtotal")} value={money(subtotalCents)} />
      {quote?.charges.map((c) => <Row key={c.name} label={`${c.name} (${c.rateBp / 100}%)`} value={money(c.amountCents)} />)}
      {quote === null ? (
        <p className="text-xs text-muted-foreground">{t("taxNote")}</p>
      ) : (
        <div className="flex items-baseline justify-between gap-3 pt-1 text-base font-semibold">
          <dt>{totalLabel}</dt>
          <dd className="tabular-nums" data-testid="guest-total">
            {quote ? money(quote.totalCents) : <Skeleton className="h-5 w-16" />}
          </dd>
        </div>
      )}
    </dl>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-3 text-muted-foreground">
      <dt>{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}
