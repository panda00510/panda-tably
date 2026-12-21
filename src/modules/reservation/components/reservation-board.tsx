"use client";

import { ArrowRightLeft, CalendarX2, ChevronLeft, ChevronRight, Clock, MoreHorizontal, Pencil, Phone, Plus, StickyNote, UserCheck, UserX, X } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/empty-state";
import { Button, buttonVariants } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { useRouter } from "@/i18n/navigation";
import { isAnonymisedPhone } from "@/lib/anonymised";
import { addDays } from "@/lib/time";
import { cn } from "@/lib/utils";
import {
  applyDetails,
  applyStart,
  applyStatus,
  applyTable,
  isLate,
  isOpen,
  type ManageActionResult,
  type ManageReason,
  type ReservationActions,
  type ReservationDetails,
  type ReservationView,
  type TableOption,
} from "../manage-types";
import { ReservationSheets, type SheetHandlers, type SheetState } from "./reservation-sheets";

/** 列表自动刷新间隔：线上又来了新订座、别的平板改了状态，不用手动刷新。 */
const REFRESH_MS = 20_000;

type Failure = Extract<ManageActionResult, { ok: false }>;

/**
 * 预订管理列表（平板横屏为基准，375px 单列）。
 * - 点按钮立刻在界面上改（乐观更新），服务端回来的真实列表再覆盖；失败（含断网）整体退回并弹提示。
 * - 有操作进行时不吃自动刷新的结果，免得旧数据把刚改的状态闪回去。
 * - 日期切换走地址（?date=），服务端按门店时区算「今天」。
 */
export function ReservationBoard({
  date,
  today,
  now: initialNow,
  timeZone,
  basePath,
  initial,
  actions,
}: {
  /** 当前看的日期（门店本地日历日）。 */
  date: string;
  /** 门店本地的今天。 */
  today: string;
  /** 服务端渲染时的当前时间（毫秒）：首屏和服务端一致，不会水合错位。 */
  now: number;
  timeZone: string;
  /** 列表页地址，日期通过 ?date= 追加。 */
  basePath: string;
  initial: ReservationView[];
  actions: ReservationActions;
}) {
  const t = useTranslations("Reservations");
  const format = useFormatter();
  const router = useRouter();
  const [navigating, startNavigation] = useTransition();
  const [rows, setRows] = useState(initial);
  const [sheet, setSheet] = useState<SheetState | null>(null);
  const [busy, setBusy] = useState<number[]>([]);
  const [now, setNow] = useState(initialNow);

  const latest = useRef(rows);
  useEffect(() => {
    latest.current = rows;
  }, [rows]);
  const inflight = useRef(0);

  // 服务端给了新数据（换日期、自动刷新）就对齐，操作进行中不动。
  useEffect(() => {
    if (inflight.current === 0) setRows(initial);
  }, [initial]);

  // 「迟到」随时间变化；标签页在后台时不刷新。
  useEffect(() => {
    const tick = () => setNow(Date.now());
    tick();
    const clock = setInterval(tick, 30_000);
    const refresh = setInterval(() => {
      if (!document.hidden && inflight.current === 0) router.refresh();
    }, REFRESH_MS);
    return () => {
      clearInterval(clock);
      clearInterval(refresh);
    };
  }, [router]);

  const go = (d: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
    startNavigation(() => router.push(`${basePath}?date=${d}`));
  };

  // ---------- 操作：乐观更新 + 回滚 ----------
  const run = useCallback(
    async (r: ReservationView, optimistic: (rows: ReservationView[]) => ReservationView[], call: () => Promise<ManageActionResult>) => {
      const before = latest.current;
      inflight.current++;
      setBusy((b) => [...b, r.id]);
      setRows(optimistic(before));
      const result = await call().catch(() => null); // 断网或服务器出错时 action 会直接抛错：退回操作前
      inflight.current--;
      setBusy((b) => b.filter((_, i) => i !== b.indexOf(r.id)));
      if (inflight.current === 0) setRows(result ? result.rows : before);
      if (!result) toast.error(t("errors.failed"));
      return result;
    },
    [t],
  );

  const explain = (f: Failure) => {
    const text: Record<Exclude<ManageReason, "slot_taken" | "too_early" | "table_in_use">, string> = {
      party_no_table: t("errors.partyNoTable"),
      not_found: t("errors.notFound"),
      bad_state: t("errors.badState"),
      slot_unavailable: t("errors.slotUnavailable"),
      table_taken: t("errors.tableTaken"),
      table_too_small: t("errors.tableTooSmall"),
      too_late: t("errors.tooLate"),
      not_started: t("errors.notStarted"),
      no_table: t("errors.noTable"),
      invalid: t("errors.invalid"),
    };
    const message =
      f.reason === "too_early"
        ? t("errors.tooEarly", { time: format.dateTime(new Date(f.opensAt ?? 0), "time", { timeZone }) })
        : f.reason === "table_in_use"
          ? t(f.tableState === "cleaning" ? "errors.tableInUseCleaning" : "errors.tableInUseDining")
          : f.reason === "slot_taken"
            ? t("errors.slotUnavailable")
            : text[f.reason];
    toast.error(message, { id: "reservation-error" });
  };

  const seat = (r: ReservationView) =>
    void run(r, (x) => applyStatus(x, r.id, "seated"), () => actions.seat(date, r.id)).then((res) => {
      if (!res) return;
      if (res.ok) toast.success(t("toasts.seated", { name: r.guestName }));
      else explain(res);
    });

  const handlers: SheetHandlers = {
    created: (next) => {
      setSheet(null);
      setRows(next);
    },
    update: (r, details: ReservationDetails) => {
      setSheet(null);
      void run(r, (x) => applyDetails(x, r.id, details), () => actions.update(date, r.id, details)).then((res) => {
        if (!res) return;
        if (res.ok) toast.success(t("toasts.updated", { name: details.guestName }));
        else explain(res);
      });
    },
    changeTime: (r, startAt) => {
      setSheet(null);
      void run(r, (x) => applyStart(x, r.id, startAt), () => actions.changeTime(date, r.id, startAt)).then((res) => {
        if (!res) return;
        if (res.ok) return void toast.success(t("toasts.timeChanged", { name: r.guestName, time: format.dateTime(new Date(startAt), "time", { timeZone }) }));
        // 新时间刚被订走：回到改约面板，把附近仍可订的时间摆出来。
        if (res.reason === "slot_taken") setSheet({ kind: "time", id: r.id, conflict: { alternatives: res.alternatives ?? [] } });
        else explain(res);
      });
    },
    changeTable: (r, table: TableOption) => {
      setSheet(null);
      void run(r, (x) => applyTable(x, r.id, { id: table.id, code: table.code }), () => actions.changeTable(date, r.id, table.id)).then((res) => {
        if (!res) return;
        if (res.ok) toast.success(t("toasts.tableChanged", { name: r.guestName, code: table.code }));
        else explain(res);
      });
    },
    cancel: (r) => {
      setSheet(null);
      void run(r, (x) => applyStatus(x, r.id, "cancelled"), () => actions.cancel(date, r.id)).then((res) => {
        if (!res) return;
        if (res.ok) toast.success(t("toasts.cancelled", { name: r.guestName }));
        else explain(res);
      });
    },
    noShow: (r) => {
      setSheet(null);
      void run(r, (x) => applyStatus(x, r.id, "no_show"), () => actions.noShow(date, r.id)).then((res) => {
        if (!res) return;
        if (res.ok) toast.success(t("toasts.noShow", { name: r.guestName }));
        else explain(res);
      });
    },
  };

  // ---------- 渲染 ----------
  const dayLabel = format.dateTime(new Date(`${date}T00:00:00Z`), { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const live = rows.filter((r) => r.status === "confirmed" || r.status === "seated" || r.status === "completed");
  const guests = live.reduce((n, r) => n + r.partySize, 0);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <div role="group" aria-label={t("dateNav")} className="flex items-center gap-1">
          <Button type="button" variant="outline" size="icon" className="size-10 rounded-xl bg-card shadow-xs" aria-label={t("prevDay")} onClick={() => go(addDays(date, -1))}>
            <ChevronLeft aria-hidden />
          </Button>
          <Input type="date" aria-label={t("pickDate")} value={date} onChange={(e) => go(e.target.value)} className="h-10 w-40 rounded-xl bg-card text-base shadow-xs" />
          <Button type="button" variant="outline" size="icon" className="size-10 rounded-xl bg-card shadow-xs" aria-label={t("nextDay")} onClick={() => go(addDays(date, 1))}>
            <ChevronRight aria-hidden />
          </Button>
        </div>
        <Button type="button" variant="outline" className="h-10 rounded-xl bg-card px-3.5 shadow-xs" disabled={date === today} onClick={() => go(today)}>
          {t("today")}
        </Button>
        <Button type="button" className="h-10 rounded-xl px-3.5 shadow-xs" onClick={() => setSheet({ kind: "new" })}>
          <Plus aria-hidden />
          {t("newBooking")}
        </Button>
        <p className="ml-auto rounded-full border bg-card px-3 py-1 text-xs font-medium text-muted-foreground shadow-xs tabular-nums" aria-live="polite">
          {t("summary", { bookings: live.length, guests })}
        </p>
      </div>

      <h2 className="text-sm font-semibold">{dayLabel}</h2>

      <div className={cn("transition-opacity", navigating && "opacity-50")} aria-busy={navigating}>
        {rows.length === 0 ? (
          <EmptyState icon={CalendarX2} title={t("emptyTitle")} description={date < today ? t("emptyPast") : t("emptyBody")} />
        ) : (
          <ul className="space-y-3">
            {rows.map((r) => (
              <Row key={r.id} r={r} now={now} timeZone={timeZone} busy={busy.includes(r.id)} onSeat={seat} onSheet={setSheet} />
            ))}
          </ul>
        )}
      </div>

      <ReservationSheets sheet={sheet} rows={rows} date={date} today={today} timeZone={timeZone} actions={actions} handlers={handlers} onDismiss={() => setSheet(null)} />
    </div>
  );
}

// 类名必须写成完整字面量，Tailwind 才能扫描到。
const badgeClass: Record<ReservationView["status"] | "late", string> = {
  confirmed: "bg-status-reserved-soft text-status-reserved-foreground",
  late: "bg-status-dining-soft text-status-dining-foreground",
  seated: "bg-status-dining-soft text-status-dining-foreground",
  completed: "bg-muted text-muted-foreground",
  cancelled: "bg-muted text-muted-foreground",
  no_show: "bg-destructive/10 text-destructive",
};
const dotClass: Record<ReservationView["status"] | "late", string> = {
  confirmed: "bg-status-reserved",
  late: "bg-status-dining",
  seated: "bg-status-dining",
  completed: "bg-status-free",
  cancelled: "bg-status-free",
  no_show: "bg-destructive",
};

function StatusBadge({ r, late }: { r: ReservationView; late: boolean }) {
  const t = useTranslations("Reservations");
  const key = late ? "late" : r.status;
  return (
    <span className={cn("inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium", badgeClass[key])}>
      <span aria-hidden className={cn("size-1.5 rounded-full", dotClass[key])} />
      {t(`status.${key}`)}
    </span>
  );
}

function Row({
  r,
  now,
  timeZone,
  busy,
  onSeat,
  onSheet,
}: {
  r: ReservationView;
  now: number;
  timeZone: string;
  busy: boolean;
  onSeat: (r: ReservationView) => void;
  onSheet: (s: SheetState) => void;
}) {
  const t = useTranslations("Reservations");
  const format = useFormatter();
  const time = (ms: number) => format.dateTime(new Date(ms), "time", { timeZone });
  const late = isLate(r, now);
  const open = isOpen(r);
  const dim = r.status === "cancelled" || r.status === "no_show";

  const statusStripe =
    late || r.status === "seated"
      ? "border-l-status-dining"
      : r.status === "confirmed"
        ? "border-l-status-reserved"
        : r.status === "no_show"
          ? "border-l-destructive"
          : "border-l-border";

  return (
    <li
      aria-busy={busy || undefined}
      className={cn(
        "rounded-2xl border border-l-4 bg-card p-3.5 shadow-xs transition-all duration-150 hover:shadow-sm sm:p-4",
        statusStripe,
        busy && "opacity-70",
      )}
    >
      <div className="flex flex-wrap items-start gap-x-4 gap-y-2">
        <div className="min-w-24 shrink-0">
          <p className={cn("text-lg font-semibold tracking-tight whitespace-nowrap tabular-nums", dim && "text-muted-foreground line-through")}>{time(r.startAt)}</p>
          <p className="text-xs whitespace-nowrap text-muted-foreground tabular-nums">{t("until", { time: time(r.endAt) })}</p>
        </div>
        <div className="min-w-0 flex-1 basis-44 space-y-1.5">
          <p className={cn("truncate text-base font-semibold tracking-tight", dim && "text-muted-foreground")}>{r.guestName}</p>
          <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-sm text-muted-foreground">
            <span className="rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-foreground tabular-nums">{t("party", { count: r.partySize })}</span>
            <span className="rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-foreground tabular-nums">{r.table ? t("tableCode", { code: r.table.code }) : t("noTable")}</span>
            {isAnonymisedPhone(r.phone) ? (
              <span className="tabular-nums">—</span>
            ) : (
              <a href={`tel:${r.phone}`} className="inline-flex items-center gap-1 rounded-sm tabular-nums outline-none transition-colors hover:text-brand focus-visible:ring-3 focus-visible:ring-ring/50">
                <Phone aria-hidden className="size-3" />
                {r.phone}
              </a>
            )}
          </p>
          {r.note && (
            <p className="flex items-start gap-1.5 text-sm break-words">
              <StickyNote aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 whitespace-pre-wrap">{r.note}</span>
            </p>
          )}
        </div>
        <StatusBadge r={r} late={late} />
      </div>

      {open && (
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t pt-3">
          <Button type="button" className="h-10" disabled={busy} onClick={() => onSeat(r)}>
            <UserCheck aria-hidden />
            {t("seat")}
          </Button>
          <Button type="button" variant="outline" className="h-10" disabled={busy} onClick={() => onSheet({ kind: "time", id: r.id })}>
            <Clock aria-hidden />
            {t("changeTime")}
          </Button>
          <Button type="button" variant="outline" className="h-10" disabled={busy} onClick={() => onSheet({ kind: "table", id: r.id })}>
            <ArrowRightLeft aria-hidden />
            {t("changeTable")}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger disabled={busy} aria-label={t("more")} className={cn(buttonVariants({ variant: "ghost", size: "icon" }), "size-10")}>
              <MoreHorizontal aria-hidden />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="min-w-48">
              <DropdownMenuItem className="h-10" onClick={() => onSheet({ kind: "edit", id: r.id })}>
                <Pencil aria-hidden />
                {t("editDetails")}
              </DropdownMenuItem>
              <DropdownMenuItem className="h-10" onClick={() => onSheet({ kind: "noShow", id: r.id })}>
                <UserX aria-hidden />
                {t("noShow")}
              </DropdownMenuItem>
              <DropdownMenuItem variant="destructive" className="h-10" onClick={() => onSheet({ kind: "cancel", id: r.id })}>
                <X aria-hidden />
                {t("cancel")}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      )}
    </li>
  );
}
