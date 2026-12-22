"use client";

// 按桌的时间轴：行 = 桌（按区域），列 = 当天营业时间。点预订开操作面板，点空档新建。不做拖拽，改时间 / 改桌走面板。
// 键盘：整个时间轴只占一个 Tab 停靠点，方向键在格子和预订之间移动；列表视图是完整的无障碍替代。
import { CalendarOff, Plus } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { EmptyState } from "@/components/empty-state";
import { localize } from "@/i18n/localized-text";
import type { Locale } from "@/i18n/routing";
import { cn } from "@/lib/utils";
import { isLate, type ReservationView } from "../manage-types";
import { busySpans, gapStarts, gapStep, onTimeline, timelineRange, type Span, type Timeline } from "../timeline-layout";

const HOUR_PX = 96;
const HOUR = 3_600_000;
/** 固定的桌号列宽度。 */
const LABEL_PX = 68;

const blockTone = {
  confirmed: "border-status-reserved bg-status-reserved-soft text-status-reserved-foreground",
  late: "border-destructive bg-card text-destructive",
  seated: "border-status-dining bg-status-dining-soft text-status-dining-foreground",
  completed: "border-border bg-muted text-muted-foreground",
  cleaning: "border-status-cleaning bg-status-cleaning-soft text-status-cleaning-foreground",
} as const;

type Item =
  | { kind: "gap"; start: number; end: number }
  | { kind: "booking"; start: number; end: number; r: ReservationView }
  /** 散客在座或待清台：只显示，不能点（在桌态看板处理）。 */
  | { kind: "walkIn"; start: number; end: number; closed: boolean; partySize: number | null };

export function TimelineView({
  data,
  rows,
  now,
  date,
  timeZone,
  onOpen,
  onGap,
}: {
  data: Timeline;
  rows: ReservationView[];
  now: number;
  date: string;
  timeZone: string;
  onOpen: (id: number) => void;
  onGap: (table: Timeline["tables"][number], startAt: number) => void;
}) {
  const t = useTranslations("Reservations");
  const format = useFormatter();
  const locale = useLocale() as Locale;
  const scroller = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState<string | null>(null);

  const range = timelineRange(data, rows, timeZone);
  const x = (ms: number) => ((ms - (range?.start ?? 0)) / HOUR) * HOUR_PX;
  const nowX = range && now >= range.start && now <= range.end ? x(now) : null;

  // 打开和换日期时滚到现在前一小时。只跟日期走：自动刷新不能把人滚走。
  const scrollTo = nowX === null ? 0 : Math.max(0, nowX - HOUR_PX);
  const target = useRef(scrollTo);
  useEffect(() => {
    target.current = scrollTo;
  });
  useEffect(() => {
    if (scroller.current) scroller.current.scrollLeft = target.current;
  }, [date]);

  if (data.tables.length === 0) return <EmptyState icon={CalendarOff} title={t("timeline.noTables")} />;
  if (!range) return <EmptyState icon={CalendarOff} title={t("timeline.closedTitle")} description={t("timeline.closedBody")} />;

  const time = (ms: number) => format.dateTime(new Date(ms), "time", { timeZone });
  const clock = (ms: number) => format.dateTime(new Date(ms), "clock", { timeZone });
  const width = x(range.end);
  const hours = Array.from({ length: Math.round((range.end - range.start) / HOUR) }, (_, i) => range.start + i * HOUR);
  // 营业时间之外画阴影。
  const closed: Span[] = [];
  let from = range.start;
  for (const open of [...data.open].sort((a, b) => a.start - b.start)) {
    if (open.start > from) closed.push({ start: from, end: open.start });
    from = Math.max(from, open.end);
  }
  if (from < range.end) closed.push({ start: from, end: range.end });

  const busy = busySpans(data, rows);
  const live = new Map(data.sessions.filter((s) => s.reservationId !== null).map((s) => [s.reservationId, s]));
  const drawn = rows.filter(onTimeline);
  const itemsOf = (tableId: number): Item[] => {
    const items: Item[] = gapStarts(data, busy.get(tableId) ?? [], now).map((start) => ({ kind: "gap", start, end: start + gapStep(data.slotMinutes) * 60_000 }));
    for (const r of drawn) {
      // 已入座的按在座会话画（中途换过桌就在新桌上，超时就画到现在）。
      const s = r.status === "seated" ? live.get(r.id) : undefined;
      if ((s?.tableId ?? r.table?.id) === tableId) items.push({ kind: "booking", start: s?.start ?? r.startAt, end: s?.end ?? r.endAt, r });
    }
    for (const s of data.sessions)
      if (s.tableId === tableId && (s.reservationId === null || !drawn.some((r) => r.id === s.reservationId)))
        items.push({ kind: "walkIn", start: s.start, end: s.end, closed: s.closed, partySize: s.partySize });
    return items.sort((a, b) => a.start - b.start);
  };

  const areaRows = data.areas.map((area) => ({ area, tables: data.tables.filter((x) => x.areaId === area.id) }));
  const order = areaRows.flatMap((a) => a.tables);
  const itemsByTable = new Map(order.map((table) => [table.id, itemsOf(table.id)]));
  // 没有桌的预订（桌已归档等）也要看得见。
  const homeless = drawn.filter((r) => r.table === null || !itemsByTable.has(r.table.id)).filter((r) => r.status !== "seated" || !live.has(r.id));

  // 默认的 Tab 停靠点：现在之后第一个可点的东西。
  const keys = order.flatMap((table) => (itemsByTable.get(table.id) ?? []).filter((i) => i.kind !== "walkIn").map((i) => ({ key: keyOf(table.id, i), start: i.start })));
  const current = keys.some((k) => k.key === active) ? active : (keys.find((k) => k.start >= now)?.key ?? keys[0]?.key ?? null);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const el = e.target as HTMLElement;
    if (el.dataset.row === undefined) return;
    const rowOf = (row: number) => [...e.currentTarget.querySelectorAll<HTMLElement>(`[data-row="${row}"]`)];
    const row = Number(el.dataset.row);
    const at = Number(el.dataset.x);
    let next: HTMLElement | undefined;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      const list = rowOf(row);
      next = list[list.indexOf(el) + (e.key === "ArrowLeft" ? -1 : 1)];
    } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      const step = e.key === "ArrowUp" ? -1 : 1;
      for (let i = row + step; !next && i >= 0 && i < order.length; i += step) next = rowOf(i).sort((a, b) => Math.abs(Number(a.dataset.x) - at) - Math.abs(Number(b.dataset.x) - at))[0];
    } else return;
    e.preventDefault();
    next?.focus();
    next?.scrollIntoView({ block: "nearest", inline: "nearest" });
  };

  const hourGrid: CSSProperties = { backgroundImage: `repeating-linear-gradient(to right, var(--border) 0 1px, transparent 1px ${HOUR_PX}px)` };
  const shade = closed.map((s) => <span key={s.start} aria-hidden data-closed className="absolute inset-y-0 bg-muted" style={{ left: x(s.start), width: x(s.end) - x(s.start) }} />);

  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">{t("timeline.hint")}</p>
      <div
        ref={scroller}
        role="group"
        aria-label={t("timeline.label")}
        onKeyDown={onKeyDown}
        // 滚动时固定的桌号列和表头不能盖住键盘焦点。
        style={{ scrollPaddingLeft: LABEL_PX, scrollPaddingTop: 40 }}
        className="relative max-h-[max(24rem,calc(100dvh-12rem))] overflow-auto overscroll-x-contain rounded-2xl border bg-card shadow-xs"
      >
        <div className="relative" style={{ width: LABEL_PX + width }}>
          {/* 钟点在上、「现在」在下，两者不会互相盖住 */}
          <div className="sticky top-0 z-30 flex h-10 border-b bg-card">
            <div className="sticky left-0 z-10 shrink-0 border-r bg-card px-2 text-xs leading-10 font-medium text-muted-foreground" style={{ width: LABEL_PX }}>
              {t("timeline.table")}
            </div>
            <div className="relative flex-1">
              {hours.map((h) => (
                <span key={h} className="absolute inset-y-0 border-l pl-1.5 text-xs leading-5 text-muted-foreground tabular-nums" style={{ left: x(h), width: HOUR_PX }}>
                  {clock(h)}
                </span>
              ))}
              {nowX !== null && (
                <span className="absolute bottom-0.5 z-10 -translate-x-1/2 rounded bg-destructive px-1 text-[11px] leading-4 font-semibold text-background tabular-nums" style={{ left: nowX }}>
                  {clock(now)}
                  <span className="sr-only">{t("timeline.now")}</span>
                </span>
              )}
            </div>
          </div>

          {areaRows.map(({ area, tables }) => (
            <div key={area.id}>
              <div className="flex h-7 border-b bg-muted/60">
                <span className="sticky left-0 px-2 text-xs leading-7 font-semibold whitespace-nowrap">{localize(area.name, locale)}</span>
              </div>
              {tables.map((table) => {
                const row = order.indexOf(table);
                return (
                  <div key={table.id} data-table={table.code} className="flex h-14 border-b last:border-b-0">
                    <div className="sticky left-0 z-20 flex shrink-0 flex-col justify-center border-r bg-card px-2 leading-tight" style={{ width: LABEL_PX }}>
                      <span className="truncate text-sm font-semibold tabular-nums">{table.code}</span>
                      <span className="text-[11px] text-muted-foreground tabular-nums">{t("timeline.seats", { count: table.capacityMax })}</span>
                    </div>
                    <div className="relative flex-1" style={hourGrid}>
                      {shade}
                      {itemsByTable.get(table.id)!.map((item) => {
                        const key = keyOf(table.id, item);
                        const left = x(item.start);
                        const w = x(item.end) - left;
                        const buffer = item.kind !== "gap" && data.turnoverMinutes > 0 && (item.kind === "walkIn" || item.r.status !== "completed") && (
                          <span
                            aria-hidden
                            className="pointer-events-none absolute inset-y-1 rounded-r-md bg-muted-foreground/15"
                            style={{ left: x(item.end), width: (data.turnoverMinutes / 60) * HOUR_PX }}
                          />
                        );
                        const roving = { "data-row": row, "data-x": Math.round(left), tabIndex: key === current ? 0 : -1, onFocus: () => setActive(key) };
                        if (item.kind === "gap")
                          return (
                            <button
                              key={key}
                              type="button"
                              {...roving}
                              data-gap={item.start}
                              aria-label={t("timeline.gap", { time: time(item.start), code: table.code })}
                              onClick={() => onGap(table, item.start)}
                              className="group absolute inset-y-1 z-[4] flex items-center justify-center rounded-md text-brand outline-none hover:bg-brand-soft focus-visible:bg-brand-soft focus-visible:ring-3 focus-visible:ring-ring/50"
                              style={{ left: left + 1, width: w - 2 }}
                            >
                              <Plus aria-hidden className="size-4 opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100" />
                            </button>
                          );
                        if (item.kind === "walkIn") {
                          const label = item.closed ? t("timeline.cleaning") : t("timeline.walkIn");
                          return (
                            <span key={key}>
                              {buffer}
                              <span
                                title={`${label} · ${clock(item.start)}–${clock(item.end)}`}
                                className={cn("absolute inset-y-1 z-[5] overflow-hidden rounded-md border border-dashed px-1.5 text-xs leading-tight whitespace-nowrap", blockTone[item.closed ? "cleaning" : "seated"])}
                                style={{ left, width: Math.max(w, 4) }}
                              >
                                <span className="block truncate pt-1 font-semibold">{label}</span>
                                {item.partySize !== null && !item.closed && <span className="block truncate">{t("party", { count: item.partySize })}</span>}
                              </span>
                            </span>
                          );
                        }
                        const { r } = item;
                        const tone = isLate(r, now) ? "late" : r.status === "seated" ? "seated" : r.status === "completed" ? "completed" : "confirmed";
                        return (
                          <span key={key}>
                            {buffer}
                            <button
                              type="button"
                              {...roving}
                              data-booking={r.id}
                              aria-label={t("timeline.booking", { time: clock(r.startAt), name: r.guestName, party: t("party", { count: r.partySize }), status: t(`status.${tone}`), code: table.code })}
                              onClick={() => onOpen(r.id)}
                              className={cn(
                                "absolute inset-y-1 overflow-hidden rounded-md border-l-4 px-1.5 text-left text-xs leading-tight whitespace-nowrap shadow-xs outline-none focus-visible:z-10 focus-visible:ring-3 focus-visible:ring-ring",
                                r.status === "completed" ? "z-[3]" : "z-[5]", // 已结束的不占桌：压在空档按钮（z-4）下面，否则空出来的时段点不到
                                tone === "late" && "border",
                                blockTone[tone],
                              )}
                              style={{ left: left + 1, width: Math.max(w - 2, 24) }}
                            >
                              <span className="block truncate font-semibold">{r.guestName}</span>{" "}
                              <span className="block truncate tabular-nums">
                                {clock(r.startAt)} · {t("party", { count: r.partySize })}
                              </span>
                            </button>
                          </span>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          ))}

          {nowX !== null && <span aria-hidden data-now className="pointer-events-none absolute top-10 bottom-0 z-10 w-0.5 bg-destructive" style={{ left: LABEL_PX + nowX - 1 }} />}
        </div>
      </div>

      {homeless.length > 0 && (
        <ul className="flex flex-wrap items-center gap-2 text-sm">
          <li className="text-muted-foreground">{t("noTable")}</li>
          {homeless.map((r) => (
            <li key={r.id}>
              <button type="button" onClick={() => onOpen(r.id)} className="h-11 rounded-lg border bg-card px-3 tabular-nums outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50">
                {time(r.startAt)} {r.guestName}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const keyOf = (tableId: number, item: Item) => `${tableId}:${item.kind}:${item.kind === "booking" ? item.r.id : item.start}`;
