"use client";

import { BarChart3, Table2 } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { seriesColor, type Series } from "./branch-series";
import type { DailyPoint } from "./compose";
import { SeriesLines } from "./series-lines";

const METRICS = ["revenue", "covers", "bookings"] as const;
type MetricKey = (typeof METRICS)[number];
const VALUE: Record<MetricKey, (p: DailyPoint) => number> = {
  revenue: (p) => p.revenueCents / 100,
  covers: (p) => p.covers,
  bookings: (p) => p.bookings,
};

/** 纵轴刻度：约 4 格，步长取 1 / 2 / 2.5 / 5 × 10^k；计数类步长至少为 1。 */
export function niceTicks(max: number, integer: boolean): number[] {
  const raw = Math.max(max, integer ? 1 : 0.01) / 4;
  const exp = 10 ** Math.floor(Math.log10(raw));
  let step = ([1, 2, 2.5, 5, 10].find((m) => m * exp >= raw) ?? 10) * exp;
  if (integer) step = Math.max(1, Math.ceil(step));
  const top = Math.ceil(max / step) * step || step;
  return Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
}

const asDate = (day: string) => new Date(`${day}T00:00:00Z`);

/**
 * 每日趋势（一次一个指标，一根纵轴），悬停 / 聚焦出提示，另有表格视图（图的无障碍替身）。
 * 「全部门店」：品牌合计柱状图——柱子 ≤ 24px 宽、相邻留 2px 缝、顶端 4px 圆角、从基线长出，颜色用 --chart-1。
 * 「按门店」：每家门店一条折线（颜色 --series-N，门店 > 8 家时第 8 条是「其他」），图例同时是显示 / 隐藏开关；
 * 提示框列出当天每条可见的线，表格视图含每家门店一列。
 * `series` 为空（只有一家门店）时没有「按门店」。
 */
export function TrendChart({ daily, series = [] }: { daily: DailyPoint[]; series?: Series[] }) {
  const t = useTranslations("Dashboard");
  const format = useFormatter();
  const [metric, setMetric] = useState<MetricKey>("revenue");
  const [view, setView] = useState<"chart" | "table">("chart");
  const [scope, setScope] = useState<"total" | "branches">("total");
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [active, setActive] = useState<number | null>(null);

  const plotRef = useRef<HTMLDivElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const canSplit = series.length > 1;
  const byBranch = canSplit && scope === "branches";
  // 「按门店」的提示框很高：放在当天竖线的一侧（右边放得下放右边，否则放左边），不盖住当天的点；窄屏两边都放不下时贴左边。
  useLayoutEffect(() => {
    const plot = plotRef.current;
    const tip = tipRef.current;
    if (!byBranch || active === null || !plot || !tip) return;
    const x = ((active + 0.5) / daily.length) * plot.clientWidth;
    const onRight = x + 12 + tip.offsetWidth <= plot.clientWidth;
    tip.style.left = `${Math.max(0, onRight ? x + 12 : x - 12 - tip.offsetWidth)}px`;
  });
  const shown = series.filter((s) => !hidden.has(s.key));
  const visible = shown.length > 0 ? shown : series;
  const lines = visible.map((s) => ({ key: s.key, slot: s.slot, values: s.points.map(VALUE[metric]) }));
  const seriesName = (s: Series) => s.name ?? t("trend.others", { count: s.merged });
  const toggle = (key: string) =>
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else if (series.filter((x) => !prev.has(x.key)).length > 1) next.add(key); // 至少留一条线
      return next;
    });

  const values = daily.map(VALUE[metric]);
  const ticks = niceTicks(Math.max(0, ...(byBranch ? lines.flatMap((l) => l.values) : values)), metric !== "revenue");
  const top = ticks[ticks.length - 1]!;
  const step = Math.ceil(daily.length / 7);
  const isMoney = metric === "revenue";

  const money = (v: number, opts: { maximumFractionDigits?: number; notation?: "compact" } = {}) =>
    format.number(v, { style: "currency", currency: "SGD", currencyDisplay: "narrowSymbol", ...opts });
  const tick = (v: number) => (!isMoney ? format.number(v) : v < 10_000 ? money(v, { maximumFractionDigits: 0 }) : money(v, { notation: "compact", maximumFractionDigits: 1 }));
  const full = (v: number) => (isMoney ? money(v) : format.number(v));
  const longDay = (d: string) => format.dateTime(asDate(d), { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
  const axisDay = (d: string, i: number) =>
    format.dateTime(asDate(d), { day: "numeric", ...(i === 0 || d.endsWith("-01") || step > 1 ? { month: "short" } : {}), timeZone: "UTC" });
  const total = values.reduce((a, b) => a + b, 0);
  const avg = daily.length > 1 ? total / daily.length : 0;

  return (
    <section aria-labelledby="trend-title" className="rounded-2xl border bg-card p-4 shadow-xs sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3">
        <div className="min-w-0">
          <h2 id="trend-title" className="text-sm font-semibold">{t("trend.title")}</h2>
          <p className="text-sm text-muted-foreground">{t("trend.total", { metric: t(`trend.metrics.${metric}`), value: full(total) })}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {canSplit && (
            <div role="group" aria-label={t("trend.scopeLabel")} className="inline-flex rounded-xl border bg-muted/60 p-1">
              {(["total", "branches"] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  aria-pressed={scope === v}
                  onClick={() => {
                    setScope(v);
                    setActive(null);
                  }}
                  className={cn(
                    "h-8 rounded-lg px-3 text-sm transition-all outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                    scope === v ? "bg-card font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {t(`trend.scope.${v}`)}
                </button>
              ))}
            </div>
          )}
          <div role="group" aria-label={t("trend.metricLabel")} className="inline-flex rounded-xl border bg-muted/60 p-1">
            {METRICS.map((m) => (
              <button
                key={m}
                type="button"
                aria-pressed={metric === m}
                onClick={() => setMetric(m)}
                className={cn(
                  "h-8 rounded-lg px-3 text-sm transition-all outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                  metric === m ? "bg-card font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {t(`trend.metrics.${m}`)}
              </button>
            ))}
          </div>
          <div role="group" aria-label={t("trend.viewLabel")} className="inline-flex rounded-xl border bg-muted/60 p-1">
            {(["chart", "table"] as const).map((v) => {
              const Icon = v === "chart" ? BarChart3 : Table2;
              return (
                <button
                  key={v}
                  type="button"
                  aria-pressed={view === v}
                  aria-label={t(`trend.view.${v}`)}
                  title={t(`trend.view.${v}`)}
                  onClick={() => setView(v)}
                  className={cn(
                    "flex size-8 items-center justify-center rounded-lg transition-all outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                    view === v ? "bg-card text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Icon aria-hidden className="size-4" />
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {byBranch && view === "chart" && (
        <ul aria-label={t("trend.legendLabel")} className="mt-4 flex flex-wrap gap-x-1.5 gap-y-1">
          {series.map((s) => {
            const on = !hidden.has(s.key);
            return (
              <li key={s.key} className="min-w-0 max-w-full">
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={() => toggle(s.key)}
                  className="flex h-8 max-w-full items-center gap-2 rounded-lg px-2 text-sm outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  <span aria-hidden className={cn("h-0.5 w-4 shrink-0 rounded-full transition-opacity", !on && "opacity-30")} style={{ backgroundColor: seriesColor(s) }} />
                  <span title={seriesName(s)} className={cn("max-w-44 truncate", on ? "text-foreground" : "text-muted-foreground line-through")}>{seriesName(s)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {view === "chart" ? (
        <div className={cn("flex gap-3", byBranch ? "mt-4" : "mt-8")} onPointerLeave={() => setActive(null)}>
          <div aria-hidden className="relative h-52 w-12 shrink-0 text-xs text-muted-foreground tabular-nums sm:h-60">
            {ticks.map((v) => (
              <span key={v} className="absolute right-0 -translate-y-1/2" style={{ bottom: `${(v / top) * 100}%` }}>
                {tick(v)}
              </span>
            ))}
          </div>
          <div className="min-w-0 flex-1">
            <div ref={plotRef} className="relative h-52 sm:h-60">
              {ticks.map((v) => (
                <div key={v} aria-hidden className={cn("absolute inset-x-0 border-t", v === 0 ? "border-border" : "border-border/50")} style={{ bottom: `${(v / top) * 100}%` }} />
              ))}
              {!byBranch && avg > 0 && (
                <div
                  aria-hidden
                  className="pointer-events-none absolute inset-x-0 z-[1] border-t border-dashed border-primary/50"
                  style={{ bottom: `${(avg / top) * 100}%` }}
                />
              )}
              {byBranch && <SeriesLines lines={lines} top={top} active={active} />}
              <ul className="absolute inset-0 flex items-end">
                {daily.map((p, i) => {
                  const v = values[i]!;
                  const label = byBranch ? [...lines].map((l) => `${seriesName(series.find((s) => s.key === l.key)!)} ${full(l.values[i]!)}`).join(", ") : full(v);
                  return (
                    <li
                      key={p.day}
                      tabIndex={0}
                      aria-label={`${longDay(p.day)}: ${label}`}
                      onPointerEnter={() => setActive(i)}
                      onPointerMove={() => setActive(i)}
                      onFocus={() => setActive(i)}
                      onBlur={() => setActive(null)}
                      className={cn("flex h-full min-w-0 flex-1 items-end justify-center rounded-t-md px-px transition-colors outline-none", active === i && !byBranch && "bg-brand-soft/60")}
                    >
                      <span
                        hidden={byBranch}
                        className={cn(
                          "w-full max-w-6 rounded-t-md bg-chart-1 transition-all ease-out motion-reduce:transition-none",
                          v > 0 && "min-h-0.5",
                          active === i && "brightness-110 shadow-sm",
                          active !== null && active !== i && "opacity-40",
                        )}
                        style={{ height: `${(v / top) * 100}%` }}
                      />
                    </li>
                  );
                })}
              </ul>
              {active !== null && (
                <div
                  ref={tipRef}
                  role="status"
                  className="pointer-events-none absolute top-0 z-10 rounded-2xl border border-border/80 bg-popover/95 px-3.5 py-2 text-popover-foreground shadow-lg backdrop-blur-md"
                  // 提示框跟着柱子横向走：位置越靠右，越往自身左边挪，永远不会超出绘图区。
                  style={byBranch ? { left: 0 } : { left: `${((active + 0.5) / daily.length) * 100}%`, transform: `translateX(${-((active + 0.5) / daily.length) * 100}%)` }}
                >
                  <p className="text-xs text-muted-foreground">{longDay(daily[active]!.day)}</p>
                  {byBranch ? (
                    <ul className="mt-1 space-y-0.5">
                      {lines
                        .map((l, order) => ({ l, order, s: series.find((x) => x.key === l.key)! }))
                        .sort((a, b) => b.l.values[active]! - a.l.values[active]! || a.order - b.order)
                        .map(({ l, s }) => (
                          <li key={l.key} className="flex items-center gap-2 whitespace-nowrap text-sm tabular-nums">
                            <span aria-hidden className="h-0.5 w-3 shrink-0 rounded-full" style={{ backgroundColor: seriesColor(s) }} />
                            <span className="font-semibold">{full(l.values[active]!)}</span>
                            <span className="max-w-32 truncate text-xs text-muted-foreground">{seriesName(s)}</span>
                          </li>
                        ))}
                    </ul>
                  ) : (
                    <p className="mt-0.5 flex items-center gap-1.5 whitespace-nowrap text-sm font-semibold tabular-nums">
                      <span aria-hidden className="size-2 rounded-full bg-chart-1" />
                      {full(values[active]!)}
                    </p>
                  )}
                </div>
              )}
            </div>
            <ul aria-hidden className="mt-1.5 flex text-xs text-muted-foreground">
              {daily.map((p, i) => (
                <li key={p.day} className="relative h-4 min-w-0 flex-1">
                  {/* 手机上绘图区只有两百多像素，每隔一个日期标签藏起来，免得叠在一起 */}
                  {i % step === 0 && <span className={cn("absolute left-1/2 -translate-x-1/2 whitespace-nowrap", (i / step) % 2 === 1 && "max-sm:hidden")}>{axisDay(p.day, i)}</span>}
                </li>
              ))}
            </ul>
          </div>
        </div>
      ) : (
        <div className="mt-4 max-h-80 overflow-auto rounded-lg border">
          {byBranch ? (
            // 按门店：当前指标，每家门店一列（隐藏的线也在表里），最后一列是合计。
            <table className="w-full text-sm">
              <caption className="sr-only">{t(`trend.metrics.${metric}`)}</caption>
              <thead className="sticky top-0 z-[2] bg-muted text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="sticky left-0 bg-muted px-3 py-2 text-left font-medium whitespace-nowrap">{t("trend.day")}</th>
                  {series.map((s) => (
                    <th key={s.key} scope="col" className="px-3 py-2 text-right font-medium">
                      <span className="flex items-center justify-end gap-1.5">
                        <span aria-hidden className="h-0.5 w-3 shrink-0 rounded-full" style={{ backgroundColor: seriesColor(s) }} />
                        <span className="max-w-32 truncate">{seriesName(s)}</span>
                      </span>
                    </th>
                  ))}
                  <th scope="col" className="px-3 py-2 text-right font-medium whitespace-nowrap">{t("trend.tableTotal")}</th>
                </tr>
              </thead>
              <tbody className="divide-y tabular-nums">
                {daily.map((p, i) => (
                  <tr key={p.day}>
                    <th scope="row" className="sticky left-0 bg-card px-3 py-1.5 text-left font-normal whitespace-nowrap">{longDay(p.day)}</th>
                    {series.map((s) => (
                      <td key={s.key} className="px-3 py-1.5 text-right whitespace-nowrap">{full(VALUE[metric](s.points[i]!))}</td>
                    ))}
                    <td className="px-3 py-1.5 text-right font-medium whitespace-nowrap">{full(values[i]!)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <table className="w-full text-sm">
              <thead className="sticky top-0 bg-muted text-xs text-muted-foreground">
                <tr>
                  <th scope="col" className="px-3 py-2 text-left font-medium">{t("trend.day")}</th>
                  {METRICS.map((m) => (
                    <th key={m} scope="col" className="px-3 py-2 text-right font-medium">{t(`trend.metrics.${m}`)}</th>
                  ))}
                  <th scope="col" className="px-3 py-2 text-right font-medium">{t("trend.metrics.seatings")}</th>
                </tr>
              </thead>
              <tbody className="divide-y tabular-nums">
                {daily.map((p) => (
                  <tr key={p.day}>
                    <th scope="row" className="px-3 py-1.5 text-left font-normal">{longDay(p.day)}</th>
                    <td className="px-3 py-1.5 text-right">{money(p.revenueCents / 100)}</td>
                    <td className="px-3 py-1.5 text-right">{format.number(p.covers)}</td>
                    <td className="px-3 py-1.5 text-right">{format.number(p.bookings)}</td>
                    <td className="px-3 py-1.5 text-right">{format.number(p.sessions)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </section>
  );
}
