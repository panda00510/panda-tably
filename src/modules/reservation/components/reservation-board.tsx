"use client";

import { CalendarRange, CalendarX2, ChevronLeft, ChevronRight, LayoutList, Plus, Search, Users, WifiOff } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { DateField } from "@/components/date-field";
import { EmptyState } from "@/components/empty-state";
import { SessionExpired } from "@/components/session-expired";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useRouter } from "@/i18n/navigation";
import { useDevicePref } from "@/lib/device-pref";
import { addDays } from "@/lib/time";
import { usePoll } from "@/lib/use-poll";
import { cn } from "@/lib/utils";
import {
  applyDetails,
  applyStart,
  applyStatus,
  applyTable,
  type ManageActionResult,
  type ManageReason,
  type ReservationActions,
  type ReservationBoardData,
  type ReservationEdit,
  type ReservationNotifies,
  type ReservationView,
  type TableOption,
} from "../manage-types";
import { partyFor } from "../timeline-layout";
import { suggestSeats, type WaitEntry, type WaitInput, type WaitlistActions, type WaitResult, type WaitTable } from "../waitlist-types";
import { clearEditDraft, readDraft, writeDraft, type EditDraftRef } from "./drafts";
import { ReservationList } from "./reservation-list";
import { ReservationSheets, type SheetHandlers, type SheetState } from "./reservation-sheets";
import { RoomCheck } from "./room-check";
import { TimelineView } from "./timeline-view";
import { WaitlistView } from "./waitlist-view";

/** 自动刷新间隔：线上又来了新订座、别的平板改了状态，不用手动刷新。 */
const REFRESH_MS = 20_000;

type Failure = Extract<ManageActionResult, { ok: false }>;

/**
 * 订座管理（平板横屏为基准，375px 单列）：列表 / 时间轴 / 候位三个视图，选哪个由本机记住，默认列表。
 * - 点按钮立刻在界面上改（乐观更新），服务端回来的真实数据再覆盖；失败（含断网）整体退回并弹提示。
 * - 每 20 秒轮询 pollUrl（见 usePoll）；连不上时保留最后的数据并提示，登录失效时提示重新登录。
 * - 有操作进行时不吃自动刷新的结果，免得旧数据把刚改的状态闪回去。
 * - 「现在」以服务端为准：按数据到达时两边的时间差走，平板时钟不准也不会误报迟到。
 * - 日期切换走地址（?date=），服务端按门店时区算「今天」（营业日）。
 */
export function ReservationBoard({
  initial,
  draftScope,
  pollUrl,
  timeZone,
  basePath,
  actions,
  waitlistActions,
  notifies,
}: {
  /** 服务端渲染的数据：换日期时是新的一份。首屏的时钟也取它的 now，和服务端一致，不会水合错位。 */
  initial: ReservationBoardData;
  /** 订座面板草稿归谁：员工 id + 门店 id。 */
  draftScope: string;
  pollUrl: string;
  timeZone: string;
  /** 列表页地址，日期通过 ?date= 追加。 */
  basePath: string;
  actions: ReservationActions;
  waitlistActions: WaitlistActions;
  notifies: ReservationNotifies;
}) {
  const t = useTranslations("Reservations");
  const w = useTranslations("Waitlist");
  const format = useFormatter();
  const router = useRouter();
  const [navigating, startNavigation] = useTransition();
  const [data, setData] = useState(initial);
  const { date, today, calendarToday, rows, timeline, waitlist } = data;
  const [waitBusy, setWaitBusy] = useState<number[]>([]);
  const [sheet, setSheet] = useState<SheetState | null>(null);
  const [busy, setBusy] = useState<number[]>([]);
  const [now, setNow] = useState(initial.now);
  const [query, setQuery] = useState("");
  // 手机屏幕窄：「还有位吗」和搜索默认收起，让第一条预订进首屏。
  const [folded, setFolded] = useState<{ room?: boolean; search?: boolean }>({});
  const [pref, setView] = useDevicePref("panda-tably:reservations-view");
  const view = pref === "timeline" || pref === "waitlist" ? pref : "list";

  const latest = useRef(data);
  useEffect(() => {
    latest.current = data;
  }, [data]);

  /** 服务端时间减本机时间。 */
  const offset = useRef(0);
  // 回到这一页（登录过期后重新登录、刷新）时打开没做完的订座面板。等拿到这一刻的列表再开：保活的页面里可能还是过期前的旧数据。
  const restore = useRef(false);
  useEffect(() => {
    restore.current = true;
  }, [draftScope]);
  const sync = useCallback(
    (next: ReservationBoardData) => {
      offset.current = next.now - Date.now();
      setNow(next.now);
      setData(next);
      if (!restore.current) return;
      restore.current = false;
      const edit = readDraft<EditDraftRef>(draftScope, "edit");
      const r = edit && next.rows.find((x) => x.id === edit.id);
      if (r && r.status !== "confirmed") writeDraft(draftScope, "edit", null); // 那条已经入座 / 取消，改不了了
      // restored：提交后关到一半就被送去登录页的面板没来得及卸载，换个 key 让它按现在的数据重新挂载。
      const open: SheetState | null = r?.status === "confirmed" ? { kind: "edit", id: r.id, restored: next.now } : readDraft(draftScope, "new") ? { kind: "new" } : null;
      if (open) setSheet((s) => s ?? open); // 已经开着的不动
    },
    [draftScope],
  );
  const { problem, gate, poll } = usePoll(pollUrl, sync, REFRESH_MS);

  // 马上重新拉一次（操作之后时间轴、候位跟着变）。在路上的那次是旧的，扔掉；地址取最新的，免得等结果时换了日期又拉回旧的一天。
  const latestPoll = useRef(poll);
  useEffect(() => {
    latestPoll.current = poll;
  }, [poll]);
  const refresh = useCallback(() => {
    gate.stop();
    void latestPoll.current();
  }, [gate]);

  // 服务端渲染了新数据（换日期）就换上；同一天的、又有操作在进行时不动。
  const adopted = useRef<ReservationBoardData | null>(null);
  useEffect(() => {
    // 保活的页面重新显示时 initial 还是原来那份：不能拿它盖掉后来轮询到的数据。
    if (adopted.current === initial) return;
    const first = adopted.current === null;
    adopted.current = initial;
    if (first) return void (offset.current = initial.now - Date.now());
    if (gate.inflight === 0 || initial.date !== latest.current.date) sync(initial);
    refresh(); // 后退时拿到的可能是缓存里的旧数据；在路上的那次轮询也作废
  }, [initial, gate, sync, refresh]);

  // 「迟到」随时间变化。
  useEffect(() => {
    const tick = () => setNow(Date.now() + offset.current);
    tick();
    const clock = setInterval(tick, 30_000);
    return () => clearInterval(clock);
  }, []);

  /** 只改那一天的列表：等结果时换了日期（或跨了营业日），旧的一天不能盖到新的上面。 */
  const setRows = useCallback((day: string, next: ReservationView[]) => setData((d) => (d.date === day ? { ...d, rows: next } : d)), []);
  const setWaitlist = (next: ReservationBoardData["waitlist"]) => setData((d) => ({ ...d, waitlist: next }));

  const go = (d: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return;
    startNavigation(() => router.push(`${basePath}?date=${d}`));
  };

  // ---------- 操作：乐观更新 + 回滚 ----------
  const run = useCallback(
    async (r: ReservationView, optimistic: (rows: ReservationView[]) => ReservationView[], call: () => Promise<ManageActionResult>) => {
      const { rows: before, date: day } = latest.current;
      setBusy((b) => [...b, r.id]);
      setRows(day, optimistic(before));
      const result = await gate.act(call); // 断网或服务器出错时 action 会直接抛错：act 返回 null，下面退回操作前
      setBusy((b) => b.filter((_, i) => i !== b.indexOf(r.id)));
      if (gate.inflight === 0) setRows(day, result ? result.rows : before);
      if (!result) toast.error(t("errors.failed"));
      refresh();
      return result;
    },
    [gate, refresh, setRows, t],
  );

  /** 通知发不出去时，成功提示后面跟一句「打电话告诉客人」。 */
  const callGuest = (r: ReservationView, sent: boolean) => (sent ? undefined : { description: t("toasts.callGuest", { phone: r.phone }), duration: 10_000 });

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
      branch_closed: t("errors.branchClosed"),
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

  // ---------- 候位 ----------
  const runWait = async (entry: WaitEntry, patch: Partial<WaitEntry>, call: () => Promise<WaitResult>, done: () => void) => {
    const before = waitlist;
    setWaitBusy((b) => [...b, entry.id]);
    setWaitlist({ ...before, entries: before.entries.map((e) => (e.id === entry.id ? { ...e, ...patch } : e)) });
    const result = await gate.act(call);
    setWaitBusy((b) => b.filter((id) => id !== entry.id));
    setWaitlist(result ? result.waitlist : before);
    refresh();
    if (!result) return void toast.error(w("errors.failed"));
    if (result.ok) done();
    else toast.error(w(`errors.${result.reason}`), { id: "waitlist-error" });
  };
  const seatWaiting = (entry: WaitEntry, table: WaitTable) =>
    void runWait(
      entry,
      { status: "seated", tableCode: table.code, closedAt: now },
      () => waitlistActions.seat(entry.id, table.id, table.until),
      () => toast.success(w("toasts.seated", { name: entry.name, code: table.code })),
    );
  const leaveWaiting = (entry: WaitEntry) =>
    void runWait(
      entry,
      { status: "left", closedAt: now },
      () => waitlistActions.leave(entry.id),
      () => toast.success(w("toasts.left", { name: entry.name })),
    );
  const addWaiting = async (input: WaitInput) => {
    const result = await gate.act(() => waitlistActions.add(input));
    if (result) setWaitlist(result.waitlist);
    refresh();
    if (result?.ok) {
      toast.success(w("toasts.added", { name: input.name }));
      return true;
    }
    toast.error(w(result ? `errors.${result.reason}` : "errors.failed"));
    return false;
  };

  const handlers: SheetHandlers = {
    created: (next) => {
      setSheet(null);
      setRows(date, next);
      refresh();
    },
    update: (r, details: ReservationEdit) => {
      setSheet(null);
      void run(r, (x) => applyDetails(x, r.id, details), () => actions.update(date, r.id, details)).then((res) => {
        if (!res) return;
        if (res.ok) {
          clearEditDraft(draftScope, r.id);
          toast.success(t("toasts.updated", { name: details.guestName }));
        }
        else explain(res);
      });
    },
    changeTime: (r, startAt) => {
      setSheet(null);
      void run(r, (x) => applyStart(x, r.id, startAt), () => actions.changeTime(date, r.id, startAt)).then((res) => {
        if (!res) return;
        if (res.ok) return void toast.success(t("toasts.timeChanged", { name: r.guestName, time: format.dateTime(new Date(startAt), "time", { timeZone }) }), callGuest(r, notifies.rescheduled));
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
        if (res.ok) toast.success(t("toasts.cancelled", { name: r.guestName }), callGuest(r, notifies.cancelled));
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
  const waiting = waitlist.entries.filter((e) => e.status === "waiting");
  const seatable = suggestSeats(waiting, waitlist.tables).size;
  const views = [
    ["list", LayoutList],
    ["timeline", CalendarRange],
    ["waitlist", Users],
  ] as const;

  const searchBox = (className: string) => (
    <label className={cn("relative block", className)}>
      <span className="sr-only">{t("search.label")}</span>
      <Search aria-hidden className="pointer-events-none absolute top-3.5 left-3 size-4 text-muted-foreground" />
      <Input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t("search.placeholder")} autoComplete="off" className="h-11 rounded-xl bg-card pl-9 text-base" />
    </label>
  );
  const foldButton = (key: "room" | "search", label: string) => (
    <Button type="button" variant={folded[key] ? "secondary" : "outline"} aria-expanded={!!folded[key]} className="h-11 rounded-xl px-3 shadow-xs sm:hidden" onClick={() => setFolded((f) => ({ ...f, [key]: !f[key] }))}>
      {label}
    </Button>
  );

  return (
    <div className="space-y-3">
      {problem === "expired" && <SessionExpired />}
      {problem === "offline" && (
        <p role="status" className="flex items-center gap-2 rounded-2xl border border-status-dining/40 bg-status-dining-soft px-3.5 py-2.5 text-sm text-status-dining-foreground">
          <WifiOff aria-hidden className="size-4 shrink-0" />
          {t("offline")}
        </p>
      )}

      {/* 标题、视图切换、主操作一行：现场页面的首屏留给预订本身。手机顶栏已经写了页面名。 */}
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="mr-1 text-xl font-semibold tracking-tight max-sm:sr-only">{t("title")}</h1>
        <div role="group" aria-label={t("views.label")} className="flex rounded-xl border bg-card p-0.5 shadow-xs">
          {views.map(([key, Icon]) => (
            <button
              key={key}
              type="button"
              aria-pressed={view === key}
              onClick={() => setView(key)}
              className={cn(
                "flex h-11 items-center gap-1.5 rounded-lg px-3 text-sm font-medium whitespace-nowrap outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                view === key ? "bg-brand-soft text-brand" : "text-muted-foreground hover:bg-muted",
              )}
            >
              <Icon aria-hidden className="size-4 max-xl:hidden" />
              {t(`views.${key}`)}
              {key === "waitlist" && waiting.length > 0 && (
                <span className={cn("rounded-full px-1.5 text-xs leading-5 tabular-nums", seatable > 0 ? "bg-primary text-primary-foreground" : "bg-muted text-foreground")}>{waiting.length}</span>
              )}
            </button>
          ))}
        </div>
        {view !== "waitlist" && (
          <Button type="button" className="h-11 min-w-11 rounded-xl px-3.5 shadow-xs" onClick={() => setSheet({ kind: "new" })}>
            <Plus aria-hidden />
            <span className="max-sm:sr-only">{t("newBooking")}</span>
          </Button>
        )}
        {view === "list" && searchBox("ml-auto w-full max-w-56 min-w-36 flex-1 max-sm:hidden")}
      </div>

      {view !== "waitlist" && seatable > 0 && (
        <p role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-primary/40 bg-brand-soft py-1 pr-1 pl-3.5 text-sm font-medium">
          {t("waitlistFree", { count: seatable })}
          <Button type="button" variant="ghost" className="h-11" onClick={() => setView("waitlist")}>
            {t("openWaitlist")}
          </Button>
        </p>
      )}

      {view === "waitlist" ? (
        <WaitlistView data={waitlist} now={now} timeZone={timeZone} busy={waitBusy} onAdd={addWaiting} onSeat={seatWaiting} onLeave={leaveWaiting} draftScope={draftScope} keepDraft={problem === "expired"} />
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <div role="group" aria-label={t("dateNav")} className="flex items-center gap-1">
              <Button type="button" variant="outline" size="icon" className="size-11 rounded-xl bg-card shadow-xs" aria-label={t("prevDay")} onClick={() => go(addDays(date, -1))}>
                <ChevronLeft aria-hidden />
              </Button>
              <DateField label={t("pickDate")} value={date} onChange={go} className="h-11 min-w-44 rounded-xl bg-card" />
              <Button type="button" variant="outline" size="icon" className="size-11 rounded-xl bg-card shadow-xs" aria-label={t("nextDay")} onClick={() => go(addDays(date, 1))}>
                <ChevronRight aria-hidden />
              </Button>
            </div>
            {date !== today && (
              <Button type="button" variant="outline" className="h-11 rounded-xl bg-card px-3.5 shadow-xs" onClick={() => go(today)}>
                {t("today")}
              </Button>
            )}
            {date >= today && (
              <div className={cn("min-w-0 max-sm:order-last max-sm:w-full", !folded.room && "max-sm:hidden")}>
                <RoomCheck
                  date={date}
                  now={now}
                  timeZone={timeZone}
                  data={timeline}
                  version={live.map((r) => `${r.id}:${r.startAt}:${r.partySize}:${r.table?.id}`).join()}
                  room={actions.room}
                  onBook={(startAt, partySize) => setSheet({ kind: "new", prefill: { startAt, partySize } })}
                />
              </div>
            )}
            {date >= today && foldButton("room", t("room.title"))}
            {view === "list" && foldButton("search", t("search.toggle"))}
            <p className="ml-auto text-xs font-medium text-muted-foreground tabular-nums" aria-live="polite">
              {t("summary", { bookings: live.length, guests })}
            </p>
            {view === "list" && (folded.search || query !== "") && searchBox("order-last w-full sm:hidden")}
          </div>

          <h2 className="sr-only">{dayLabel}</h2>

          <div className={cn("transition-opacity", navigating && "opacity-50")} aria-busy={navigating}>
            {view === "timeline" ? (
              <TimelineView
                data={timeline}
                rows={rows}
                now={now}
                date={date}
                timeZone={timeZone}
                onOpen={(id) => setSheet({ kind: "view", id })}
                onGap={(table, startAt) => setSheet({ kind: "new", prefill: { startAt, partySize: partyFor(table), table } })}
              />
            ) : rows.length === 0 ? (
              <EmptyState icon={CalendarX2} title={t("emptyTitle")} description={date < today ? t("emptyPast") : t("emptyBody")} />
            ) : (
              <ReservationList rows={rows} now={now} timeZone={timeZone} busy={busy} query={view === "list" ? query : ""} onSeat={seat} onSheet={setSheet} />
            )}
          </div>
        </>
      )}

      <ReservationSheets
        sheet={sheet}
        rows={rows}
        date={date}
        today={calendarToday}
        now={now}
        timeZone={timeZone}
        actions={actions}
        notifies={notifies}
        handlers={handlers}
        draftScope={draftScope}
        onSeat={(r) => {
          setSheet(null);
          seat(r);
        }}
        onSheet={setSheet}
        onDismiss={() => {
          // 主动返回 / 关掉 = 不要这份草稿了。登录过期时例外：面板盖着「重新登录」的提示，关掉它只是为了去登录。
          if (problem !== "expired" && sheet?.kind === "new") writeDraft(draftScope, "new", null);
          if (problem !== "expired" && sheet?.kind === "edit") clearEditDraft(draftScope, sheet.id);
          setSheet(null);
        }}
      />
    </div>
  );
}
