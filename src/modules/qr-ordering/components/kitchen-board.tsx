"use client";

import { Check, ChevronDown, ChefHat, Undo2, Volume2, VolumeOff, WifiOff } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import { localize } from "@/i18n/localized-text";
import type { Locale } from "@/i18n/routing";
import { cn } from "@/lib/utils";
import {
  ageLevel,
  applyServed,
  applyUndo,
  LATE_AFTER_MINUTES,
  takeNewTickets,
  WARN_AFTER_MINUTES,
  type AgeLevel,
  type KitchenActionResult,
  type KitchenActions,
  type KitchenState,
  type KitchenTicket,
} from "../kitchen-types";
import { playDing, setSoundPref, unlockAudio, useSoundPref } from "./kitchen-sound";

/** 轮询间隔，和桌态看板一致（ARCHITECTURE 第 2 节：3–5 秒）。 */
const POLL_MS = 4000;
/** 「已下单多久」的刷新间隔；显示精度是分钟，10 秒足够。 */
const CLOCK_MS = 10_000;

// 票的年龄档配色：全部用 design token（琥珀 = 用餐中色，红 = destructive）。
const AGE_STYLE: Record<AgeLevel, { card: string; header: string; bar: string; pill: string }> = {
  fresh: { card: "border-border", header: "bg-muted/35", bar: "bg-primary/60", pill: "bg-background text-muted-foreground ring-1 ring-border" },
  warn: { card: "border-status-dining/70", header: "bg-status-dining-soft/65", bar: "bg-status-dining", pill: "bg-status-dining-soft text-status-dining-foreground ring-1 ring-status-dining/35" },
  late: { card: "border-destructive/80", header: "bg-destructive/10", bar: "bg-destructive", pill: "bg-destructive/15 text-destructive ring-1 ring-destructive/30" },
};

/**
 * 出单列表（平板横屏为基准，375px 单列）：
 * - 待出的票按下单先后排，最早的在最前；点「已出」整张票出。最近 30 分钟刚出的票在底部可展开，每张有「撤销」。
 * - 每 4 秒轮询 pollUrl；标签页在后台时暂停，切回来立刻补一次；连不上时保留最后的列表并提示。
 * - 点按钮立刻在界面上改（乐观更新），服务端返回的真实列表再覆盖；请求失败、断网则退回并提示。
 * - 有操作在进行时丢弃轮询结果，避免旧数据把刚改的状态闪回去。
 * - 「已下单多久」用服务器时钟校准（state.now），平板自己的时间不准也不影响颜色档。
 */
export function KitchenBoard({ initial, pollUrl, actions }: { initial: KitchenState; pollUrl: string; actions: KitchenActions }) {
  const t = useTranslations("Kitchen");
  const [state, setState] = useState(initial);
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState<number[]>([]);
  const [recentOpen, setRecentOpen] = useState(false);
  const [clock, setClock] = useState(initial.now);

  const soundOn = useSoundPref();
  const [audioReady, setAudioReady] = useState(false);
  const soundOnRef = useRef(soundOn);
  useEffect(() => {
    soundOnRef.current = soundOn;
  }, [soundOn]);
  // 提示音（D17）：只为「页面加载之后才到的票」响。seen 里先放进加载时已有的所有票。
  const seen = useRef<Set<number>>(new Set());
  useEffect(() => {
    takeNewTickets(seen.current, initial);
  }, [initial]);
  // 浏览器要求先有用户操作才允许出声：第一次点击 / 按键时解锁（或页面上点开关）。
  // 监听 click 而不是 pointerdown：解锁后「点一下页面启用」那行提示会消失、下面的内容整体上移，
  // 如果在按下的瞬间就移走，第一下点「已出」会落空（按下和抬起不在同一个按钮上，点击丢失）。
  useEffect(() => {
    const unlock = () => {
      if (unlockAudio()) setAudioReady(true);
    };
    window.addEventListener("click", unlock, { once: true });
    window.addEventListener("keydown", unlock, { once: true });
    return () => {
      window.removeEventListener("click", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, []);

  const latest = useRef(state);
  const offset = useRef(0); // 服务器时钟 − 本机时钟
  const inflight = useRef(0);
  const epoch = useRef(0); // 每次操作开始 / 结束都加一：轮询发出时记下它，回来时不一致就丢弃

  const receive = useCallback((next: KitchenState) => {
    if (takeNewTickets(seen.current, next).length > 0 && soundOnRef.current) playDing();
    offset.current = next.now - Date.now();
    latest.current = next;
    setState(next);
    setClock(next.now);
  }, []);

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
    async (ticket: KitchenTicket, optimistic: (s: KitchenState) => KitchenState, call: () => Promise<KitchenActionResult>) => {
      const before = latest.current;
      inflight.current++;
      epoch.current++;
      setBusy((b) => [...b, ticket.id]);
      const guess = optimistic(before);
      latest.current = guess;
      setState(guess);
      // 断网或服务器出错时 action 会直接抛错：接住它，退回操作前的列表。
      const result = await call().catch(() => null);
      inflight.current--;
      epoch.current++;
      setBusy((b) => b.filter((_, i) => i !== b.indexOf(ticket.id)));
      // 还有别的操作在进行时先不覆盖，等最后一个回来（或下一次轮询）再对齐。
      if (inflight.current === 0) receive(result ? result.state : before);
      if (!result) toast.error(t("failed", { code: ticket.tableCode }));
      else if (!result.ok) toast.error(t(result.reason === "session_closed" ? "errors.closed" : "errors.gone", { code: ticket.tableCode }));
    },
    [receive, t],
  );

  const serve = (ticket: KitchenTicket) => run(ticket, (s) => applyServed(s, ticket.id, Date.now() + offset.current), () => actions.markServed(ticket.id));
  const undo = (ticket: KitchenTicket) => run(ticket, (s) => applyUndo(s, ticket.id), () => actions.undo(ticket.id));

  return (
    <div className="space-y-5">
      {offline && (
        <p role="status" className="flex items-center gap-2 rounded-lg border bg-muted px-3 py-2 text-sm text-muted-foreground">
          <WifiOff aria-hidden className="size-4 shrink-0" />
          {t("offline")}
        </p>
      )}

      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 rounded-2xl border bg-card px-4 py-3 shadow-xs">
        <p aria-live="polite" className="flex items-center gap-2 text-sm font-semibold">
          <span className={cn("size-2 rounded-full", state.open.length > 0 ? "bg-status-dining" : "bg-brand")} />
          {t("waiting", { count: state.open.length })}
        </p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <p className="text-xs text-muted-foreground">{t("legend", { warn: WARN_AFTER_MINUTES, late: LATE_AFTER_MINUTES })}</p>
          <Button
            type="button"
            variant={soundOn ? "secondary" : "outline"}
            aria-pressed={soundOn}
            onClick={() => {
              // 点开关本身就是用户操作：顺便解锁声音，开的时候响一声让人确认听得到。
              const on = !soundOn;
              setSoundPref(on);
              if (unlockAudio()) setAudioReady(true);
              if (on) setTimeout(playDing, 150); // 等 resume 生效
            }}
            className="h-9 rounded-xl px-3"
          >
            {soundOn ? <Volume2 aria-hidden className="text-brand" /> : <VolumeOff aria-hidden />}
            {t(soundOn ? "sound.on" : "sound.off")}
          </Button>
        </div>
      </div>
      {soundOn && !audioReady && (
        <p role="status" className="rounded-lg border border-dashed px-3 py-2 text-sm text-muted-foreground">
          {t("sound.tapToEnable")}
        </p>
      )}

      {state.open.length === 0 ? (
        <EmptyState icon={ChefHat} title={t("empty.title")} description={t("empty.description")} />
      ) : (
        <ul className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
          {state.open.map((ticket) => (
            <li key={ticket.id}>
              <TicketCard ticket={ticket} ageMs={clock - ticket.createdAt} busy={busy.includes(ticket.id)} onServe={() => void serve(ticket)} />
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
                    <ServedRow ticket={ticket} ageMs={clock - (ticket.servedAt ?? clock)} busy={busy.includes(ticket.id)} onUndo={() => void undo(ticket)} />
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

/** 一张待出的票：桌号最大、一眼能认；右上角是已下单多久（随时间变色）；菜按下单顺序列出。 */
function TicketCard({ ticket, ageMs, busy, onServe }: { ticket: KitchenTicket; ageMs: number; busy: boolean; onServe: () => void }) {
  const t = useTranslations("Kitchen");
  const minutes = wholeMinutes(ageMs);
  const age = minutes < 1 ? t("age.justNow") : t("age.minutes", { minutes });
  const level = ageLevel(ageMs);
  const style = AGE_STYLE[level];
  return (
    <article className={cn("relative flex h-full flex-col overflow-hidden rounded-2xl border-2 bg-card shadow-sm transition-all duration-200 hover:shadow-md", style.card)}>
      <span aria-hidden className={cn("h-1.5 w-full", style.bar)} />
      <header className={cn("flex items-center justify-between gap-3 border-b px-4 py-3", style.header)}>
        <div className="flex min-w-0 items-baseline gap-2">
          <h3 className="truncate font-display text-3xl font-semibold tracking-tight">{ticket.tableCode}</h3>
          <span className="shrink-0 rounded-md bg-background/85 px-2 py-0.5 text-xs font-medium text-muted-foreground ring-1 ring-border/70">{t("round", { seq: ticket.seq })}</span>
        </div>
        <span className={cn("inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-sm font-semibold tabular-nums", style.pill)}>
          {level === "late" && (
            <span className="relative flex size-2">
              <span aria-hidden className="absolute inline-flex size-full animate-ping rounded-full bg-destructive opacity-75 motion-reduce:animate-none" />
              <span aria-hidden className="relative inline-flex size-2 rounded-full bg-destructive" />
            </span>
          )}
          {age}
        </span>
      </header>
      <Lines ticket={ticket} className="flex-1 divide-y divide-border/60 px-4 py-2" big />
      <div className="border-t bg-muted/20 p-3.5">
        <Button type="button" size="lg" disabled={busy} onClick={onServe} className="h-12 w-full rounded-xl text-base font-semibold shadow-xs transition-all active:scale-[0.98]">
          <Check aria-hidden className="size-5" />
          {t("markServed")}
        </Button>
      </div>
    </article>
  );
}

function ServedRow({ ticket, ageMs, busy, onUndo }: { ticket: KitchenTicket; ageMs: number; busy: boolean; onUndo: () => void }) {
  const t = useTranslations("Kitchen");
  return (
    <article className="flex items-start gap-3 rounded-2xl border bg-card px-4 py-3.5 shadow-xs">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <h3 className="text-lg font-semibold">{ticket.tableCode}</h3>
          <span className="text-sm text-muted-foreground">{t("round", { seq: ticket.seq })}</span>
          <span className="text-xs text-muted-foreground">{t("servedAgo", { minutes: wholeMinutes(ageMs) })}</span>
        </div>
        <Lines ticket={ticket} className="mt-1" />
      </div>
      <Button type="button" variant="outline" size="lg" disabled={busy} onClick={onUndo} className="h-11 shrink-0">
        <Undo2 aria-hidden className="size-4" />
        {t("undo")}
      </Button>
    </article>
  );
}

/** 菜名按这台设备的界面语种显示（缺译回落默认语种，再回落任意语种）。 */
function Lines({ ticket, className, big }: { ticket: KitchenTicket; className?: string; big?: boolean }) {
  const t = useTranslations("Kitchen");
  const locale = useLocale() as Locale;
  return (
    <ul className={cn(big ? "divide-y divide-border/60" : "space-y-2", className)}>
      {ticket.lines.map((line) => (
        <li key={line.id} className={cn("flex items-start gap-3", big && "py-2.5")}>
          <span
            className={cn(
              "flex shrink-0 items-center justify-center rounded-xl font-semibold tabular-nums",
              big ? "min-w-11 bg-brand-soft px-2 py-1 text-xl leading-6 text-brand" : "w-7 text-base text-muted-foreground",
            )}
          >
            {line.quantity}×
          </span>
          <div className="min-w-0 flex-1">
            <p className={cn("font-medium break-words", big ? "text-xl leading-7" : "text-base")}>{localize(line.name, locale)}</p>
            {line.options.length > 0 && (
              <p className="text-sm text-muted-foreground">
                {line.options.map((o) => `${localize(o.group, locale)}: ${localize(o.option, locale)}`).join(" · ")}
              </p>
            )}
            {line.note && (
              <p className="mt-1 rounded-md bg-status-dining-soft px-2 py-1 text-sm font-medium break-words text-status-dining-foreground">
                {t("noteLine", { note: line.note })}
              </p>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}
