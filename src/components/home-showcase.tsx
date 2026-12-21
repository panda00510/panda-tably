"use client";

import { CalendarCheck2, Check, ChefHat, Clock, LayoutGrid, Minus, Plus, QrCode, ShoppingBasket, Sparkles } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { cn } from "@/lib/utils";

type Mode = "booking" | "ordering" | "floor";
type DemoState = "free" | "reserved" | "dining" | "cleaning";

const SLOTS = ["18:30", "19:00", "19:30", "20:00"] as const;
const CYCLE: Record<DemoState, DemoState> = {
  free: "reserved",
  reserved: "dining",
  dining: "cleaning",
  cleaning: "free",
};

/**
 * 首页可交互产品演示台：访客可直接在首页切换「订座 / 扫码点单 / 平板桌态」并点击体验真实微交互。
 */
export function HomeShowcase() {
  const t = useTranslations("Home");
  const status = useTranslations("TableStatus");
  const [mode, setMode] = useState<Mode>("booking");
  const [slot, setSlot] = useState<string>("19:30");
  const [cart, setCart] = useState<Record<string, number>>({ dish1: 1, dish2: 2, dish3: 0 });
  const [tables, setTables] = useState<{ code: string; seats: number; state: DemoState }[]>([
    { code: "A01", seats: 2, state: "free" },
    { code: "A02", seats: 4, state: "dining" },
    { code: "B01", seats: 4, state: "reserved" },
    { code: "B02", seats: 6, state: "cleaning" },
  ]);

  const dishes = [
    { id: "dish1", name: t("preview.dish1"), price: 12.8 },
    { id: "dish2", name: t("preview.dish2"), price: 4.5 },
    { id: "dish3", name: t("preview.dish3"), price: 14.5 },
  ];

  const totalCount = Object.values(cart).reduce((a, b) => a + b, 0);
  const totalPrice = dishes.reduce((sum, d) => sum + d.price * (cart[d.id] ?? 0), 0);

  const bump = (id: string, delta: number) =>
    setCart((prev) => ({ ...prev, [id]: Math.max(0, Math.min(9, (prev[id] ?? 0) + delta)) }));

  const cycleTable = (code: string) =>
    setTables((prev) => prev.map((tb) => (tb.code === code ? { ...tb, state: CYCLE[tb.state] } : tb)));

  const tabs: { id: Mode; label: string; icon: typeof CalendarCheck2 }[] = [
    { id: "booking", label: t("preview.tabBooking"), icon: CalendarCheck2 },
    { id: "ordering", label: t("preview.tabOrdering"), icon: QrCode },
    { id: "floor", label: t("preview.tabFloor"), icon: LayoutGrid },
  ];

  return (
    <div className="relative overflow-hidden rounded-3xl border border-border/80 bg-card/95 shadow-lg backdrop-blur-md">
      {/* 顶部模式切换条 */}
      <div className="flex items-center justify-between gap-2 border-b border-border/70 bg-muted/40 px-3.5 py-2.5">
        <div role="tablist" aria-label={t("preview.liveLabel")} className="inline-flex rounded-xl bg-muted/80 p-1">
          {tabs.map((tab) => {
            const active = mode === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setMode(tab.id)}
                className={cn(
                  "inline-flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs font-medium transition-all outline-none select-none focus-visible:ring-3 focus-visible:ring-ring/50",
                  active ? "bg-card text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <tab.icon aria-hidden className={cn("size-3.5", active && "text-brand")} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
        <span className="hidden items-center gap-1 text-[11px] font-medium text-brand sm:inline-flex">
          <Sparkles aria-hidden className="size-3" />
          {t("preview.tryIt")}
        </span>
      </div>

      {/* 演示内容区 */}
      <div className="min-h-[17.5rem] p-5">
        {mode === "booking" && (
          <div className="space-y-4 animate-fade-up">
            <div className="grid grid-cols-4 gap-2">
              {SLOTS.map((s) => {
                const selected = slot === s;
                return (
                  <button
                    key={s}
                    type="button"
                    onClick={() => setSlot(s)}
                    className={cn(
                      "flex h-10 items-center justify-center gap-1 rounded-xl border text-xs font-semibold tabular-nums transition-all active:scale-95",
                      selected
                        ? "border-primary bg-primary text-primary-foreground shadow-sm"
                        : "bg-background text-foreground hover:border-primary/40 hover:bg-brand-soft",
                    )}
                  >
                    {selected && <Check aria-hidden className="size-3 animate-pop-bump" />}
                    {s}
                  </button>
                );
              })}
            </div>

            {/* 迷你电子预订票 */}
            <div className="relative overflow-hidden rounded-2xl border border-primary/20 bg-brand-banner p-4 text-primary-foreground shadow-md">
              <div aria-hidden className="pointer-events-none absolute inset-0 bg-dot-grid-inverse opacity-45" />
              <div className="relative flex items-center justify-between gap-2 text-xs opacity-90">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <CalendarCheck2 aria-hidden className="size-3.5" />
                  {t("preview.passTitle")}
                </span>
                <span className="rounded-full bg-primary-foreground/20 px-2 py-0.5 text-[11px] font-semibold">
                  {status("reserved")}
                </span>
              </div>
              <p key={slot} className="relative mt-2.5 font-display text-4xl font-semibold tracking-tight tabular-nums animate-pop-bump">
                {slot}
              </p>
              <p className="relative mt-1 flex items-center gap-1.5 text-xs opacity-90">
                <Clock aria-hidden className="size-3.5" />
                {t("preview.tableLabel")}
              </p>
            </div>
          </div>
        )}

        {mode === "ordering" && (
          <div className="space-y-3 animate-fade-up">
            <ul className="space-y-2">
              {dishes.map((dish) => {
                const qty = cart[dish.id] ?? 0;
                return (
                  <li
                    key={dish.id}
                    className={cn(
                      "flex items-center justify-between gap-3 rounded-xl border p-2.5 transition-colors",
                      qty > 0 ? "border-primary/40 bg-brand-soft/45" : "bg-background/70",
                    )}
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{dish.name}</p>
                      <p className="text-xs font-medium text-brand tabular-nums">S${dish.price.toFixed(2)}</p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      {qty > 0 && (
                        <>
                          <button
                            type="button"
                            onClick={() => bump(dish.id, -1)}
                            aria-label={`Remove ${dish.name}`}
                            className="flex size-7 items-center justify-center rounded-full border bg-card text-foreground transition-transform active:scale-90"
                          >
                            <Minus aria-hidden className="size-3.5" />
                          </button>
                          <span key={qty} className="min-w-4 text-center text-xs font-semibold tabular-nums animate-pop-bump">
                            {qty}
                          </span>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => bump(dish.id, 1)}
                        aria-label={`Add ${dish.name}`}
                        className="flex size-7 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-xs transition-transform active:scale-90"
                      >
                        <Plus aria-hidden className="size-3.5" />
                      </button>
                    </div>
                  </li>
                );
              })}
            </ul>

            <div className="flex h-11 items-center justify-between rounded-xl bg-primary px-3.5 text-primary-foreground shadow-sm">
              <span className="flex items-center gap-2 text-xs font-semibold">
                <ShoppingBasket aria-hidden className="size-4" />
                {t("preview.statusReady")} · {totalCount}
              </span>
              <span key={totalPrice} className="text-sm font-semibold tabular-nums animate-pop-bump">
                S${totalPrice.toFixed(2)}
              </span>
            </div>
          </div>
        )}

        {mode === "floor" && (
          <div className="space-y-3 animate-fade-up">
            <div className="grid grid-cols-2 gap-2.5">
              {tables.map((tb) => (
                <button
                  key={tb.code}
                  type="button"
                  onClick={() => cycleTable(tb.code)}
                  className={cn(
                    "relative flex flex-col items-start gap-2 overflow-hidden rounded-xl border p-3 text-left transition-all active:scale-[0.97]",
                    tb.state === "free" && "border-border bg-card",
                    tb.state === "reserved" && "border-status-reserved/45 bg-status-reserved-soft/80",
                    tb.state === "dining" && "border-status-dining/50 bg-status-dining-soft/80",
                    tb.state === "cleaning" && "border-status-cleaning/45 bg-status-cleaning-soft/80",
                  )}
                >
                  <div className="flex w-full items-center justify-between">
                    <span className="text-base font-semibold tabular-nums">{tb.code}</span>
                    <span className="text-[11px] text-muted-foreground tabular-nums">{tb.seats}P</span>
                  </div>
                  <span
                    className={cn(
                      "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium",
                      tb.state === "free" && "bg-muted text-status-free-foreground",
                      tb.state === "reserved" && "bg-status-reserved-soft text-status-reserved-foreground ring-1 ring-status-reserved/30",
                      tb.state === "dining" && "bg-status-dining-soft text-status-dining-foreground ring-1 ring-status-dining/30",
                      tb.state === "cleaning" && "bg-status-cleaning-soft text-status-cleaning-foreground ring-1 ring-status-cleaning/30",
                    )}
                  >
                    <span
                      className={cn(
                        "size-1.5 rounded-full",
                        tb.state === "free" && "bg-status-free",
                        tb.state === "reserved" && "bg-status-reserved",
                        tb.state === "dining" && "bg-status-dining",
                        tb.state === "cleaning" && "bg-status-cleaning",
                      )}
                    />
                    {status(tb.state)}
                  </span>
                </button>
              ))}
            </div>
            <p className="flex items-center justify-between text-xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <ChefHat aria-hidden className="size-3.5 text-brand" />
                {t("preview.liveLabel")}
              </span>
              <span className="text-brand">{t("preview.tryIt")}</span>
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
