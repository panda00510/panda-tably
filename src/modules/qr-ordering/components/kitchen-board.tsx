"use client";

import { Ban, Check, ChevronDown, ChefHat, Circle, Maximize, Minimize, Undo2, Volume2, VolumeOff, WifiOff } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import { localize } from "@/i18n/localized-text";
import type { Locale } from "@/i18n/routing";
import { useChime } from "@/lib/alert-sound";
import { useDevicePref } from "@/lib/device-pref";
import { formatDuration } from "@/lib/duration";
import { cn } from "@/lib/utils";
import {
  ageLevel,
  isRepeatTap,
  applyAcknowledge,
  applyLine,
  applyServed,
  applyUndo,
  LATE_AFTER_MINUTES,
  takeNewCancellations,
  takeNewTickets,
  toServe,
  WARN_AFTER_MINUTES,
  type AgeLevel,
  type KitchenActionResult,
  type KitchenActions,
  type KitchenLine,
  type KitchenState,
  type KitchenTicket,
  type Tap,
} from "../kitchen-types";
import { useWakeLock } from "./kitchen-wake-lock";

/** 轮询间隔，和桌态看板一致（ARCHITECTURE 第 2 节：3–5 秒）。 */
const POLL_MS = 4000;
/** 「已下单多久」的刷新间隔；显示精度是分钟，10 秒足够。 */
const CLOCK_MS = 10_000;

// 票的年龄档配色：全部用 design token（琥珀 = 用餐中色，红 = destructive）。
const AGE_STYLE: Record<AgeLevel, { card: string; header: string; bar: string; pill: string }> = {
  fresh: { card: "border-border", header: "bg-muted/35", bar: "bg-primary/60", pill: "bg-background text-muted-foreground ring-1 ring-border" },
  warn: { card: "border-status-dining/70", header: "bg-status-dining-soft/65", bar: "bg-status-dining", pill: "bg-status-dining-soft text-status-dining-foreground ring-1 ring-status-dining/35" },
  late: { card: "border-destructive/80", header: "bg-destructive/10", bar: "bg-destructive", pill: "bg-background text-destructive ring-1 ring-destructive/50" },
};

/**
 * 出单列表（平板横屏为基准，375px 单列）：
 * - 待出的票按下单先后排，最早的在最前。点一道菜出一道（可撤销），「整单已出」一键出整张（D32）。
 *   最近 30 分钟刚出齐的票在底部可展开，每张有「撤销」。
 * - 全屏模式（本机记住）：盖住侧栏和页头、字放大到两米外能看清、屏幕保持常亮；按「退出全屏」或 Esc 退出。
 * - 没出的菜被退了（D34）：那张票上出现红色的「已取消」条，响一声，厨房点「知道了」之前票不会消失。
 * - 每 4 秒轮询 pollUrl；标签页在后台时暂停，切回来立刻补一次；连不上时保留最后的列表并提示。
 * - 点按钮立刻在界面上改（乐观更新），服务端返回的真实列表再覆盖；请求失败、断网则退回并提示。
 * - 有操作在进行时丢弃轮询结果，避免旧数据把刚改的状态闪回去。
 * - 「已下单多久」用服务器时钟校准（state.now），平板自己的时间不准也不影响颜色档。
 */
export function KitchenBoard({ initial, pollUrl, actions }: { initial: KitchenState; pollUrl: string; actions: KitchenActions }) {
  const t = useTranslations("Kitchen");
  const [state, setState] = useState(initial);
  const [offline, setOffline] = useState(false);
  // 在途的操作："t<票 id>" 或 "l<行 id>"：只禁用正在提交的那一个按钮，其他菜照常可以点。
  const [busy, setBusy] = useState<string[]>([]);
  const [recentOpen, setRecentOpen] = useState(false);
  const [clock, setClock] = useState(initial.now);

  const [fullPref, setFullPref] = useDevicePref("panda-tably:kitchen-full");
  const full = fullPref === "1";
  const awake = useWakeLock(full);
  const setFull = (on: boolean) => {
    setFullPref(on ? "1" : "0");
    // 能进系统全屏就顺便进（要用户点击才行）；刷新后只能恢复页面内的全屏。
    if (on) void document.documentElement.requestFullscreen?.().catch(() => undefined);
    else if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  };
  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setFullPref("0");
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [full, setFullPref]);

  const { on: soundOn, ready: audioReady, ring, toggle: toggleSound } = useChime();
  // 提示音（D17）：只为「页面加载之后才到的票、才发生的退菜」响。seen 里先放进加载时已有的。
  const seen = useRef<Set<number>>(new Set());
  const seenCancels = useRef<Set<number>>(new Set());
  useEffect(() => {
    takeNewTickets(seen.current, initial);
    takeNewCancellations(seenCancels.current, initial);
  }, [initial]);
  const latest = useRef(state);
  const offset = useRef(0); // 服务器时钟 − 本机时钟
  const inflight = useRef(0);
  const epoch = useRef(0); // 每次操作开始 / 结束都加一：轮询发出时记下它，回来时不一致就丢弃

  const receive = useCallback((next: KitchenState) => {
    const newTickets = takeNewTickets(seen.current, next).length > 0;
    const newCancels = takeNewCancellations(seenCancels.current, next);
    if (newTickets || newCancels) ring();
    offset.current = next.now - Date.now();
    latest.current = next;
    setState(next);
    setClock(next.now);
  }, [ring]);

  useEffect(() => {
    offset.current = initial.now - Date.now();
    const timer = setInterval(() => setClock(Date.now() + offset.current), CLOCK_MS);
    return () => clearInterval(timer);
  }, [initial.now]);

  // ---------- 轮询 ----------
  useEffect(() => {
    let stopped = false;
    const tick = async () => {
      if (document.hidden || inflight.current > 0) return;
      const sent = epoch.current;
      try {
        const res = await fetch(pollUrl, { cache: "no-store" });
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as KitchenState;
        if (stopped) return;
        setOffline(false);
        if (inflight.current === 0 && epoch.current === sent) receive(data);
      } catch {
        if (!stopped) setOffline(true);
      }
    };
    const timer = setInterval(tick, POLL_MS);
    const onVisible = () => !document.hidden && void tick();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [pollUrl, receive]);

  // ---------- 操作：乐观更新 + 回滚 ----------
  const run = useCallback(
    async (ticket: KitchenTicket, id: string, optimistic: (s: KitchenState) => KitchenState, call: () => Promise<KitchenActionResult>) => {
      const before = latest.current;
      inflight.current++;
      epoch.current++;
      setBusy((b) => [...b, id]);
      const guess = optimistic(before);
      latest.current = guess;
      setState(guess);
      // 断网或服务器出错时 action 会直接抛错：接住它，退回操作前的列表。
      const result = await call().catch(() => null);
      inflight.current--;
      epoch.current++;
      setBusy((b) => b.filter((_, i) => i !== b.indexOf(id)));
      // 还有别的操作在进行时先不覆盖，等最后一个回来（或下一次轮询）再对齐。
      if (inflight.current === 0) receive(result ? result.state : before);
      if (!result) toast.error(t("failed", { code: ticket.tableCode }));
      else if (!result.ok)
        toast.error(t(result.reason === "session_closed" ? "errors.closed" : result.reason === "cancelled" ? "errors.cancelled" : "errors.gone", { code: ticket.tableCode }));
    },
    [receive, t],
  );

  const serve = (ticket: KitchenTicket) => run(ticket, `t${ticket.id}`, (s) => applyServed(s, ticket.id, Date.now() + offset.current), () => actions.markServed(ticket.id));
  const undo = (ticket: KitchenTicket) => run(ticket, `t${ticket.id}`, (s) => applyUndo(s, ticket.id), () => actions.undo(ticket.id));
  const toggleLine = (ticket: KitchenTicket, line: KitchenLine) => {
    const served = line.servedAt === null;
    return run(ticket, `l${line.id}`, (s) => applyLine(s, line.id, served, Date.now() + offset.current), () => (served ? actions.serveLine(line.id) : actions.undoLine(line.id)));
  };

  const acknowledge = (ticket: KitchenTicket, line: KitchenLine) =>
    run(ticket, `c${line.id}`, (s) => applyAcknowledge(s, line.id, Date.now() + offset.current), () => actions.acknowledge(line.id, line.unseen!.id));

  const soundButton = (
    <Button
      type="button"
      variant={soundOn ? "secondary" : "outline"}
      aria-pressed={soundOn}
      onClick={toggleSound}
      className="h-11 rounded-xl px-3"
    >
      {soundOn ? <Volume2 aria-hidden className="text-brand" /> : <VolumeOff aria-hidden />}
      {t(soundOn ? "sound.on" : "sound.off")}
    </Button>
  );

  // 只剩退菜提示的票不算「待出」。
  const waiting = state.open.filter((ticket) => ticket.lines.some(toServe)).length;

  return (
    <div className={cn("space-y-4", full && "fixed inset-0 z-50 overflow-y-auto overscroll-contain bg-background p-4")}>
      {offline && (
        <p role="status" className="flex items-center gap-2 rounded-lg border bg-muted px-3 py-2 text-sm text-muted-foreground">
          <WifiOff aria-hidden className="size-4 shrink-0" />
          {t("offline")}
        </p>
      )}

      {/* 标题、待出数量和两个开关一行，票尽量靠上。手机顶栏已经写了页面名。 */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex items-baseline gap-3">
          <h1 className="text-xl font-semibold tracking-tight max-sm:sr-only">{t("title")}</h1>
          <p aria-live="polite" className={cn("flex items-center gap-2 font-semibold", full ? "text-2xl" : "text-sm")}>
            <span className={cn("size-2 rounded-full", waiting > 0 ? "bg-status-dining" : "bg-brand")} />
            {t("waiting", { count: waiting })}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <p className="text-xs text-muted-foreground max-md:hidden">{t("legend", { warn: WARN_AFTER_MINUTES, late: LATE_AFTER_MINUTES })}</p>
          {soundButton}
          <Button type="button" variant="outline" aria-pressed={full} onClick={() => setFull(!full)} className="h-11 rounded-xl px-3">
            {full ? <Minimize aria-hidden /> : <Maximize aria-hidden />}
            {t(full ? "full.exit" : "full.enter")}
          </Button>
        </div>
      </div>
      {full && awake !== null && <p className="text-xs text-muted-foreground">{t(awake ? "full.awake" : "full.noWakeLock")}</p>}
      {soundOn && !audioReady && (
        <p role="status" className="text-xs text-muted-foreground">
          {t("sound.tapToEnable")}
        </p>
      )}

      {state.open.length === 0 ? (
        <EmptyState icon={ChefHat} title={t("empty.title")} description={t("empty.description")} />
      ) : (
        <ul className={cn("grid items-start gap-4", full ? "grid-cols-[repeat(auto-fill,minmax(min(22rem,100%),1fr))]" : "md:grid-cols-2 2xl:grid-cols-3")}>
          {state.open.map((ticket) => (
            <li key={ticket.id}>
              <TicketCard
                ticket={ticket}
                ageMs={clock - ticket.createdAt}
                busy={busy}
                full={full}
                onServe={() => void serve(ticket)}
                onLine={(line) => void toggleLine(ticket, line)}
                onAcknowledge={(line) => void acknowledge(ticket, line)}
              />
            </li>
          ))}
        </ul>
      )}

      <section aria-labelledby="kitchen-recent" className="border-t pt-4">
        <h2 id="kitchen-recent">
          <button
            type="button"
            aria-expanded={recentOpen}
            aria-controls="kitchen-recent-list"
            onClick={() => setRecentOpen((o) => !o)}
            className="flex min-h-11 w-full items-center gap-2 rounded-lg px-1 text-left text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <ChevronDown aria-hidden className={cn("size-4 shrink-0 text-muted-foreground transition-transform", !recentOpen && "-rotate-90")} />
            {t("recent.title")}
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground tabular-nums">{state.served.length}</span>
          </button>
        </h2>
        {recentOpen && (
          <div id="kitchen-recent-list" className="mt-2 space-y-2">
            <p className="px-1 text-xs text-muted-foreground">{t("recent.hint")}</p>
            {state.served.length === 0 ? (
              <p className="rounded-lg border border-dashed px-3 py-6 text-center text-sm text-muted-foreground">{t("recent.empty")}</p>
            ) : (
              <ul className="space-y-2">
                {state.served.map((ticket) => (
                  <li key={ticket.id}>
                    <ServedRow ticket={ticket} ageMs={clock - (ticket.servedAt ?? clock)} busy={busy.includes(`t${ticket.id}`)} onUndo={() => void undo(ticket)} />
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

const wholeMinutes = (ms: number) => Math.max(0, Math.floor(ms / 60_000));

/** 一张待出的票：桌号最大、一眼能认；右上角是已下单多久（随时间变色）；菜按下单顺序列出，点一道出一道。 */
function TicketCard({
  ticket,
  ageMs,
  busy,
  full,
  onServe,
  onLine,
  onAcknowledge,
}: {
  ticket: KitchenTicket;
  ageMs: number;
  busy: string[];
  full: boolean;
  onServe: () => void;
  onLine: (line: KitchenLine) => void;
  onAcknowledge: (line: KitchenLine) => void;
}) {
  const t = useTranslations("Kitchen");
  const td = useTranslations("Duration");
  const minutes = wholeMinutes(ageMs);
  const age = minutes < 1 ? t("age.justNow") : formatDuration(td, minutes);
  const level = ageLevel(ageMs);
  const style = AGE_STYLE[level];
  // 进度只数还要做的和做过的；整行退掉的不算。
  const counted = ticket.lines.filter((l) => l.quantity > 0);
  const done = counted.filter((l) => l.servedAt !== null).length;
  const pending = ticket.lines.some(toServe);
  // 出一道后这行收矮、下面的菜上移：同一个位置紧接着的第二下是连点，忽略，免得把下一道也标成已出。
  const lastTap = useRef<Tap | null>(null);
  const tapLine = (line: KitchenLine, tap: Tap) => {
    if (isRepeatTap(lastTap.current, tap)) return;
    lastTap.current = tap;
    onLine(line);
  };
  return (
    <article className={cn("relative flex flex-col overflow-hidden rounded-2xl border-2 bg-card shadow-sm", style.card)}>
      <span aria-hidden className={cn("h-1.5 w-full", style.bar)} />
      <header className={cn("flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b px-4 py-2.5", style.header)}>
        <div className="flex min-w-0 items-baseline gap-2">
          <h3 className={cn("truncate font-semibold tracking-tight", full ? "text-5xl" : "text-3xl")}>{ticket.tableCode}</h3>
          <span className={cn("shrink-0 rounded-md bg-background/85 px-2 py-0.5 font-medium text-muted-foreground ring-1 ring-border/70", full ? "text-base" : "text-xs")}>
            {t("round", { seq: ticket.seq })}
          </span>
        </div>
        <span className={cn("inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 font-semibold tabular-nums", full ? "text-2xl" : "text-sm", style.pill)}>
          {level === "late" && (
            <span className="relative flex size-2">
              <span aria-hidden className="absolute inline-flex size-full animate-ping rounded-full bg-destructive opacity-75 motion-reduce:animate-none" />
              <span aria-hidden className="relative inline-flex size-2 rounded-full bg-destructive" />
            </span>
          )}
          {age}
        </span>
      </header>
      <ul className="divide-y divide-border/60">
        {ticket.lines.map((line) => (
          <Fragment key={line.id}>
            {line.unseen && <CancelNotice line={line} full={full} busy={busy.includes(`c${line.id}`)} onAcknowledge={() => onAcknowledge(line)} />}
            {line.quantity > 0 ? (
              <TicketLine line={line} full={full} busy={busy.includes(`l${line.id}`)} onToggle={(e) => tapLine(line, { at: e.timeStamp, x: e.clientX, y: e.clientY, detail: e.detail })} />
            ) : (
              !line.unseen && <CancelledLine line={line} full={full} />
            )}
          </Fragment>
        ))}
      </ul>
      {pending && (
        <div className="space-y-2 border-t bg-muted/20 p-3">
          {done > 0 && <p className={cn("font-medium text-muted-foreground tabular-nums", full ? "text-lg" : "text-sm")}>{t("progress", { done, total: counted.length })}</p>}
          <Button type="button" size="lg" disabled={busy.includes(`t${ticket.id}`)} onClick={onServe} className={cn("w-full rounded-xl font-semibold", full ? "h-16 text-2xl" : "h-12 text-base")}>
            <Check aria-hidden className="size-5" />
            {t("markServed")}
          </Button>
        </div>
      )}
    </article>
  );
}

/** 刚退掉、厨房还没看到的菜：红条写清退了几份和原因，点「知道了」收起。 */
function CancelNotice({ line, full, busy, onAcknowledge }: { line: KitchenLine; full: boolean; busy: boolean; onAcknowledge: () => void }) {
  const t = useTranslations("Kitchen");
  const tr = useTranslations("CancelReason");
  const locale = useLocale() as Locale;
  const { quantity, reason, note } = line.unseen!;
  const name = localize(line.name, locale);
  return (
    // alert 放在 li 里面：直接给 li 换角色，列表结构就坏了。
    <li>
      {/* 票窄（手机、两三列）时「知道了」换到下一行，菜名不会被挤成一长条 */}
      <div role="alert" className="flex flex-wrap items-center gap-3 bg-destructive/10 px-4 py-3">
        <Ban aria-hidden className={cn("shrink-0 text-destructive", full ? "size-9" : "size-6")} />
        <div className="min-w-0 flex-1 basis-56">
          <p className={cn("font-semibold break-words text-destructive", full ? "text-3xl leading-10" : "text-lg leading-6")}>{t("cancelled", { quantity, name })}</p>
          <p className={cn("break-words", full ? "text-xl" : "text-sm")}>
            {tr(reason)}
            {note && ` · ${note}`}
            {line.options.length > 0 && ` · ${line.options.map((o) => localize(o.option, locale)).join(" · ")}`}
          </p>
        </div>
        <Button type="button" variant="outline" disabled={busy} aria-label={t("acknowledgeLabel", { name })} onClick={onAcknowledge} className={cn("ml-auto shrink-0 border-destructive/50", full ? "h-16 px-5 text-xl" : "h-11 px-3")}>
          {t("acknowledge")}
        </Button>
      </div>
    </li>
  );
}

/** 整行退掉、厨房也看过了：划掉留个底，不占地方。 */
function CancelledLine({ line, full }: { line: KitchenLine; full: boolean }) {
  const t = useTranslations("Kitchen");
  const locale = useLocale() as Locale;
  return (
    <li className={cn("flex min-h-11 items-center gap-3 bg-muted/40 px-4 text-muted-foreground", full ? "text-xl" : "text-sm")}>
      <span className="w-11 shrink-0 text-center font-medium tabular-nums">{line.cancelled}×</span>
      <span className="min-w-0 flex-1 truncate line-through">{localize(line.name, locale)}</span>
      <span className="shrink-0 font-medium text-destructive">{t("cancelledTag")}</span>
    </li>
  );
}

/** 票上的一道菜。没出：整行是「标记已出」按钮；出了：划掉变淡，右边「撤销」（不整行可点，免得连点两下又撤回来）。 */
function TicketLine({ line, full, busy, onToggle }: { line: KitchenLine; full: boolean; busy: boolean; onToggle: (e: React.MouseEvent) => void }) {
  const t = useTranslations("Kitchen");
  const locale = useLocale() as Locale;
  const name = localize(line.name, locale);
  const served = line.servedAt !== null;
  // 读屏名字按看得见的文字拼（数量、菜名、选项、备注），语音控制说得出屏幕上的字就点得到。
  const details = [...line.options.map((o) => `${localize(o.group, locale)}: ${localize(o.option, locale)}`), line.note && t("noteLine", { note: line.note })].filter(Boolean).join(" · ");
  const row = cn("flex w-full items-start gap-3 px-4 text-left", full ? "min-h-20 py-4" : "min-h-14 py-2.5");
  const body = <LineBody line={line} full={full} big />;
  // 出了的菜收成一行，让没出的菜留在眼前；位置不动，点过的手指下面不会换成别的顺序。
  if (served)
    return (
      <li className="flex items-center gap-3 bg-muted/40 py-0.5 pr-4 pl-4 text-muted-foreground">
        <span className={cn("w-11 shrink-0 text-center font-medium tabular-nums", full ? "text-xl" : "text-sm")}>{line.quantity}×</span>
        <span className={cn("min-w-0 flex-1 truncate line-through", full ? "text-xl" : "text-sm")}>{name}</span>
        <span className="sr-only">{t("lineServed")}</span>
        <Button type="button" variant="ghost" disabled={busy} aria-label={t("undoLine", { name })} onClick={onToggle} className={cn("shrink-0", full ? "size-14" : "size-11")}>
          <Undo2 aria-hidden className="size-5" />
        </Button>
      </li>
    );
  return (
    <li>
      <button
        type="button"
        disabled={busy}
        aria-label={details ? t("serveLineWith", { name, quantity: line.quantity, details }) : t("serveLine", { name, quantity: line.quantity })}
        onClick={onToggle}
        className={cn(row, "cursor-pointer outline-none hover:bg-muted/50 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset active:bg-brand-soft disabled:opacity-50")}
      >
        {body}
        <Circle aria-hidden className={cn("mt-0.5 shrink-0 text-muted-foreground/70", full ? "size-9" : "size-6")} />
      </button>
    </li>
  );
}

/** 一行菜的内容：数量、菜名、选项、备注。菜名按这台设备的界面语种显示（缺译回落默认语种，再回落任意语种）。 */
function LineBody({ line, big, full }: { line: KitchenLine; big?: boolean; full?: boolean }) {
  const t = useTranslations("Kitchen");
  const locale = useLocale() as Locale;
  return (
    <>
      <span
        className={cn(
          "flex shrink-0 items-center justify-center rounded-xl font-semibold tabular-nums",
          big ? cn("min-w-11 bg-brand-soft px-2 py-1 text-brand", full ? "text-3xl leading-9" : "text-xl leading-6") : "w-7 text-base text-muted-foreground",
        )}
      >
        {line.quantity}×
      </span>{" "}
      {/* span 之间留空格：读屏和语音控制拿到的可见文字不会把两段粘在一起 */}
      <span className="block min-w-0 flex-1">
        <span className={cn("block font-medium break-words", full ? "text-3xl leading-10" : big ? "text-xl leading-7" : "text-base")}>
          {localize(line.name, locale)}
        </span>{" "}
        {line.options.length > 0 && (
          <span className={cn("block text-muted-foreground", full ? "text-xl" : "text-sm")}>
            {line.options.map((o) => `${localize(o.group, locale)}: ${localize(o.option, locale)}`).join(" · ")}
          </span>
        )}{" "}
        {line.quantity > 0 && line.cancelled > 0 && !line.unseen && (
          <span className={cn("block font-medium text-destructive", full ? "text-xl" : "text-sm")}>{t("cancelledSome", { count: line.cancelled })}</span>
        )}{" "}
        {line.note && (
          <span className={cn("mt-1 block rounded-md bg-status-dining-soft px-2 py-1 font-medium break-words text-status-dining-foreground", full ? "text-2xl" : "text-sm")}>
            {t("noteLine", { note: line.note })}
          </span>
        )}
      </span>
    </>
  );
}

function ServedRow({ ticket, ageMs, busy, onUndo }: { ticket: KitchenTicket; ageMs: number; busy: boolean; onUndo: () => void }) {
  const t = useTranslations("Kitchen");
  const td = useTranslations("Duration");
  const locale = useLocale() as Locale;
  const minutes = wholeMinutes(ageMs);
  return (
    <article className="flex items-start gap-3 rounded-2xl border bg-card px-4 py-3.5 shadow-xs">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <h3 className="text-lg font-semibold">{ticket.tableCode}</h3>
          <span className="text-sm text-muted-foreground">{t("round", { seq: ticket.seq })}</span>
          <span className="text-xs text-muted-foreground">{minutes < 1 ? t("servedNow") : t("servedAgo", { duration: formatDuration(td, minutes) })}</span>
        </div>
        <ul className="mt-1 space-y-2">
          {ticket.lines.map((line) =>
            line.quantity > 0 ? (
              <li key={line.id} className="flex items-start gap-3">
                <LineBody line={line} />
              </li>
            ) : (
              <li key={line.id} className="flex items-start gap-3 text-muted-foreground">
                <span className="w-7 shrink-0 text-center tabular-nums">{line.cancelled}×</span>
                <span className="min-w-0 flex-1 break-words">
                  <span className="line-through">{localize(line.name, locale)}</span> · {t("cancelledTag")}
                </span>
              </li>
            ),
          )}
        </ul>
      </div>
      <Button type="button" variant="outline" size="lg" disabled={busy} onClick={onUndo} className="h-11 shrink-0">
        <Undo2 aria-hidden className="size-4" />
        {t("undo")}
      </Button>
    </article>
  );
}
