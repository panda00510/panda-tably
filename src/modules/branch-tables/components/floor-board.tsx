"use client";

import { Armchair, Brush, Check, Clock, DoorClosed, LayoutList, Map as MapIcon, Play, Receipt, TriangleAlert, UserCheck, Volume2, VolumeOff, WifiOff } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/empty-state";
import { SessionExpired } from "@/components/session-expired";
import { Button } from "@/components/ui/button";
import { useBackClose } from "@/components/use-back-close";
import { Link } from "@/i18n/navigation";
import { localize } from "@/i18n/localized-text";
import type { Locale } from "@/i18n/routing";
import { useChime } from "@/lib/alert-sound";
import { useDevicePref } from "@/lib/device-pref";
import { newKey } from "@/lib/new-key";
import { isSignedOut } from "@/lib/post-json";
import { usePoll } from "@/lib/use-poll";
import { cn } from "@/lib/utils";
import { floorAttention, isUrgent, tableAttention } from "../attention";
import {
  applyClear,
  applyClose,
  applyExtend,
  applyMove,
  applyOpen,
  applyResolve,
  applySeat,
  countByState,
  EXTEND_MINUTES,
  OPTIMISTIC_SESSION_ID,
  TABLE_STATES,
  type Floor,
  type FloorActionResult,
  type FloorActions,
  type FloorTable,
  type TableState,
} from "../board";
import { FloorMap } from "./floor-map";
import { FloorSheet, type RenderPanel, type SheetHandlers, type SheetState } from "./floor-sheet";
import { AttentionIcon, StatusDot, TableCard, useAttentionText } from "./table-card";

type Filter = "all" | TableState;

/**
 * 桌态看板（平板横屏为基准）：顶部是需要处理的桌和桌态筛选，下面按区域是桌卡网格或平面图（本机记住选择）。
 * 桌卡只放一个主操作，其余在桌台面板里（点卡片打开）。
 * - 每 4 秒轮询 pollUrl（见 usePoll）；连不上时保留最后的桌态并提示，登录失效时提示重新登录。
 * - 点按钮立刻在界面上改（乐观更新），服务端返回的真实桌态再覆盖；请求失败、断网则整体退回，并弹出提示。
 * - 有操作在进行时丢弃轮询结果，避免旧数据把刚改的状态闪回去。
 * - 操作是可中断的请求（见 app 层的 floor-api）：某张桌卡住只禁用这张桌，别的照常点。
 */
export function FloorBoard({
  initial,
  pollUrl,
  actions,
  defaultDurationMinutes,
  setupHref,
  renderBill,
  renderOrders,
  renderAdd,
  canCloseUnpaid = false,
}: {
  initial: Floor;
  pollUrl: string;
  actions: FloorActions;
  /** 开台默认占桌多久（订座规则里的用餐时长）。 */
  defaultDurationMinutes: number;
  /** 能设置桌台的角色才给：空状态里的「去设置」。 */
  setupHref?: string;
  /** 结账面板（billing 模块的界面，由页面注入）；不传则看板没有「结账」按钮。 */
  renderBill?: RenderPanel;
  /** 「已点的菜」面板（qr-ordering 模块的界面，由页面注入）。 */
  renderOrders?: RenderPanel;
  /** 员工代点面板。 */
  renderAdd?: RenderPanel;
  /** 经理及以上：被拒的关台可以选「不收款关台」。服务端会再校验，这里只决定显示不显示。 */
  canCloseUnpaid?: boolean;
}) {
  const t = useTranslations("FloorBoard");
  const te = useTranslations("SessionExpired");
  const ts = useTranslations("TableStatus");
  const locale = useLocale() as Locale;
  const format = useFormatter();
  const [floor, setFloor] = useState(initial);
  const [filter, setFilter] = useState<Filter>("all");
  const [sheet, setSheet] = useState<SheetState | null>(null);
  // 平板的返回手势关面板，不离开桌态页。和右上角的关闭一样，不拦。
  useBackClose(sheet !== null && floor.tables.some((x) => x.id === sheet.tableId), () => setSheet(null));
  const [busy, setBusy] = useState<number[]>([]);
  const [showRest, setShowRest] = useState(false);
  const [view, setView] = useDevicePref("panda-tably:floor-view");
  const plan = view === "plan";
  const attentionText = useAttentionText();
  const tk = useTranslations("Kitchen.sound");
  // 提示音（和出单页同一个开关）：每条新的客人请求响一次。加载时就有的不响。
  const { on: soundOn, ring, toggle: toggleSound } = useChime();
  const heard = useRef(new Set(requestIds(initial)));
  useEffect(() => {
    const fresh = requestIds(floor).filter((id) => !heard.current.has(id));
    for (const id of fresh) heard.current.add(id);
    if (fresh.length > 0) ring();
  }, [floor, ring]);
  // 从顶部提示条跳过去：滚到可见、给它焦点（焦点框就是高亮）。等下一帧，好让刚改的筛选先渲染出来。
  const jumpTo = (tableId: number) =>
    requestAnimationFrame(() => {
      const el = document.getElementById(`table-${tableId}`);
      const target = el instanceof HTMLButtonElement ? el : el?.querySelector("button");
      el?.scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
      target?.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
    });

  const latest = useRef(floor);
  useEffect(() => {
    latest.current = floor;
  }, [floor]);

  const { problem, gate, poll } = usePoll(pollUrl, setFloor);

  // 开台请求编号（M13）：同一张桌、同样的人数和时长沿用同一个，回应丢了再点，服务端认得出是同一次开台。
  // 拿到明确结果、或看到这桌真的有人了（乐观的临时会话号是负数，不算）就丢掉。
  const openKeys = useRef(new Map<number, { input: string; key: string }>());
  useEffect(() => {
    for (const x of floor.tables) if (x.session && x.session.id > 0) openKeys.current.delete(x.id);
  }, [floor]);

  // ---------- 操作：乐观更新 + 回滚 ----------
  const run = useCallback(
    async (table: FloorTable, optimistic: (f: Floor) => Floor, call: () => Promise<FloorActionResult>): Promise<FloorActionResult | null> => {
      const before = latest.current;
      setBusy((b) => [...b, table.id]);
      setFloor(optimistic(before));
      // 断网、超时、服务器出错时请求抛错：act 接住它返回 null，下面退回操作前的桌态。
      let signedOut = false;
      const result = await gate.act(() =>
        call().catch((e) => {
          signedOut = isSignedOut(e);
          throw e;
        }),
      );
      setBusy((b) => b.filter((_, i) => i !== b.indexOf(table.id))); // 同一张桌可能有两个请求在途，只摘掉一个
      // 还有别的操作在进行时先不覆盖，等最后一个回来（或下一次轮询）再对齐，免得把另一张桌的乐观状态闪回去。
      if (gate.inflight === 0) setFloor(result ? result.floor : before);
      if (!result) {
        toast.error(signedOut ? te("body") : t("failed", { code: table.code }));
        // 没收到回应的操作可能已经办成了，马上对一次账；登录失效时这一次轮询会亮出重新登录的提示。
        void poll();
      }
      return result;
    },
    [gate, poll, t, te],
  );

  const explain = (table: FloorTable, r: Extract<FloorActionResult, { ok: false }>) => {
    const code = table.code;
    const text =
      r.error === "reservation"
        ? r.reason === "too_early"
          ? t("errors.seatTooEarly", { code, time: format.dateTime(new Date(r.startsAt ?? 0), "time") })
          : r.reason === "too_late"
            ? t("errors.seatTooLate", { code })
            : r.reason === "table_taken"
              ? t("errors.seatTaken", { code })
              : r.reason === "no_table"
                ? t("errors.seatNoTable", { code })
                : t("errors.badState", { code })
        : r.error === "inUse"
        ? t(r.inUse === "cleaning" ? "errors.inUseCleaning" : "errors.inUseDining", { code })
        : r.error === "tooLong"
          ? t("errors.extendTooLong", { code })
          : r.error === "badState"
          ? t("errors.badState", { code })
          : r.error === "notFound"
            ? t("errors.notFound", { code })
            : t("errors.invalid");
    toast.error(text, { id: `floor-${table.id}` });
  };

  const clear = (table: FloorTable) => {
    const sessionId = table.session?.id;
    if (sessionId === undefined) return;
    void run(table, (f) => applyClear(f, table.id), () => actions.clear(sessionId)).then((r) => r && !r.ok && explain(table, r));
  };

  const handlers: SheetHandlers = {
    show: setSheet,
    clear: (table) => {
      setSheet(null);
      clear(table);
    },
    open: (table, input) => {
      setSheet(null);
      const signature = `${input.partySize}/${input.durationMinutes}`;
      const last = openKeys.current.get(table.id);
      const key = last?.input === signature ? last.key : newKey();
      openKeys.current.set(table.id, { input: signature, key });
      void run(table, (f) => applyOpen(f, table.id, input.partySize, input.durationMinutes), () => actions.open(table.id, input, key)).then((r) => {
        if (r) openKeys.current.delete(table.id);
        if (!r || r.ok) return;
        // 和订座冲突：回到开台面板，说明几点有订座，让人缩短时长（或回头换桌）。
        if (r.error === "booked") setSheet({ kind: "open", tableId: table.id, booked: { startsAt: r.startsAt ?? null } });
        else explain(table, r);
      });
    },
    seat: (table) => {
      setSheet(null);
      const reservationId = table.reservation?.id;
      if (reservationId === undefined) return;
      void run(table, (f) => applySeat(f, table.id), () => actions.seat(reservationId)).then((r) => {
        if (!r) return;
        if (r.ok) return void toast.success(t("seated", { code: table.code }));
        explain(table, r);
      });
    },
    walkIn: (table) => setSheet({ kind: "open", tableId: table.id }),
    move: (table, sessionId, toId) => {
      setSheet(null);
      const target = latest.current.tables.find((x) => x.id === toId);
      if (!target) return;
      void run(table, (f) => applyMove(f, table.id, toId), () => actions.move(sessionId, toId, table.id)).then((r) => {
        if (!r) return;
        if (r.ok) {
          toast.success(t("moved", { from: table.code, to: target.code }));
          // 超座只提醒、不拦；换成了才说，被拒（目标桌刚被占）时不能同时弹「可以继续」。
          const party = table.session?.partySize;
          if (party && party > target.capacityMax) toast.warning(t("overSeats", { code: target.code, count: target.capacityMax, party }), { duration: 10_000 });
          return;
        }
        if (r.error === "booked") toast.error(t("errors.targetBooked", { code: target.code }), { id: `floor-${table.id}` });
        else if (r.error === "inUse") toast.error(t("errors.targetInUse", { code: target.code }), { id: `floor-${table.id}` });
        else explain(table, r);
      });
    },
    close: (table, sessionId, force, confirmUnserved) => {
      setSheet(null);
      void run(table, (f) => applyClose(f, table.id), () => actions.close(sessionId, force, confirmUnserved)).then((r) => {
        if (!r || r.ok) return;
        // 有下过单没付款：回到关台面板，改为引导去结账（经理可选不收款关台）。
        if (r.error === "unpaid") setSheet({ kind: "close", tableId: table.id, sessionId, unpaid: true });
        // 厨房还有没出的单（D16）：回到关台面板，列出它们，确认后才关台。
        else if (r.error === "unserved") setSheet({ kind: "close", tableId: table.id, sessionId, force, unserved: r.unserved ?? [] });
        else explain(table, r);
      });
    },
    extend: (table) => {
      setSheet(null);
      const sessionId = table.session?.id;
      const endsAt = table.session?.expectedEndAt;
      if (sessionId === undefined || endsAt == null) return;
      void run(table, (f) => applyExtend(f, table.id), () => actions.extend(sessionId, endsAt)).then((r) => {
        if (!r) return;
        if (r.ok) return void toast.success(t("extended", { code: table.code, minutes: EXTEND_MINUTES }));
        // 后面有订座挡着：不延长，说明几点有订座。
        if (r.error === "booked")
          toast.error(r.startsAt == null ? t("errors.extendBookedUnknown", { code: table.code }) : t("errors.extendBooked", { code: table.code, time: format.dateTime(new Date(r.startsAt), "time") }), { id: `floor-${table.id}` });
        else explain(table, r);
      });
    },
    bill: (table, sessionId) => setSheet({ kind: "bill", tableId: table.id, sessionId }),
    resolve: (table, requestId) => {
      void run(table, (f) => applyResolve(f, table.id, requestId), () => actions.resolve(requestId)).then((r) => r && !r.ok && explain(table, r));
    },
  };

  // ---------- 渲染 ----------
  if (floor.tables.length === 0) {
    return (
      <EmptyState
        icon={Armchair}
        title={t("emptyTitle")}
        description={t("emptyBody")}
        action={
          setupHref && (
            <Button nativeButton={false} render={<Link href={setupHref} />} className="h-11 px-4">
              {t("emptyAction")}
            </Button>
          )
        }
      />
    );
  }

  const counts = countByState(floor.tables);
  const visible = filter === "all" ? floor.tables : floor.tables.filter((x) => x.state === filter);
  const filters: Filter[] = ["all", ...TABLE_STATES];
  const alerts = floorAttention(floor);
  const alertTables = new Set(alerts.map((a) => a.table.id)).size;
  // 急事排在前面直接列出，其余收成「另 N 项」；没有急事时全列出来。
  const urgent = alerts.filter((a) => isUrgent(a.attention));
  const urgentTables = new Set(urgent.map((a) => a.table.id)).size;
  const rest = urgent.length > 0 ? alerts.length - urgent.length : 0;
  const shownAlerts = urgent.length > 0 && !showRest ? urgent : alerts;

  const card = (table: FloorTable) => {
    const pending = busy.includes(table.id) || table.session?.id === OPTIMISTIC_SESSION_ID;
    return (
      <li key={table.id}>
        <TableCard
          table={table}
          now={floor.now}
          busy={pending}
          onOpen={() => setSheet({ kind: "table", tableId: table.id })}
          action={<CardAction table={table} now={floor.now} disabled={pending} canBill={renderBill !== undefined} onSheet={setSheet} onClear={clear} onResolve={handlers.resolve} />}
        />
      </li>
    );
  };
  const grid = (tables: FloorTable[]) => <ul className="grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-2">{tables.map(card)}</ul>;

  return (
    <div className="space-y-3">
      {problem === "expired" && <SessionExpired />}
      {problem === "offline" && (
        <p role="status" className="flex items-center gap-2 rounded-2xl border border-status-dining/40 bg-status-dining-soft px-3.5 py-2.5 text-sm text-status-dining-foreground">
          <WifiOff aria-hidden className="size-4 shrink-0" />
          {t("offline")}
        </p>
      )}

      {/* 异常优先：客人按铃的排最前（一点就处理掉），然后是系统发现要过去的桌；点桌号跳到那张桌 */}
      {alerts.length > 0 && (
        <section aria-label={t("attentionTitle", { count: alertTables })} className={cn("flex items-center gap-2 rounded-2xl border p-1.5", urgent.length > 0 ? "border-destructive/40 bg-destructive/5" : "bg-card")}>
          <p className={cn("flex shrink-0 items-center gap-1.5 pl-1.5 text-sm font-semibold", urgent.length > 0 ? "text-destructive" : "text-muted-foreground")}>
            {urgent.length > 0 ? <TriangleAlert aria-hidden className="size-4" /> : <Clock aria-hidden className="size-4" />}
            <span className="tabular-nums">{urgent.length > 0 ? urgentTables : alertTables}</span>
          </p>
          <ul className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto p-0.5 [scrollbar-width:thin] max-sm:[mask-image:linear-gradient(to_right,black_calc(100%-2rem),transparent)] max-sm:pr-8">
            {shownAlerts.map(({ table, attention }) => (
              <li key={`${table.id}-${attention.kind}`} className={cn("flex max-w-full shrink-0 overflow-hidden rounded-lg border bg-card shadow-xs", isUrgent(attention) && "border-destructive")}>
                <button
                  type="button"
                  onClick={() => {
                    if (filter !== "all" && filter !== table.state) setFilter("all");
                    jumpTo(table.id);
                  }}
                  className="flex h-11 min-w-0 items-center gap-2 px-3 text-sm whitespace-nowrap outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
                >
                  <span className="font-semibold tabular-nums">{table.code}</span>
                  <span className={cn("flex min-w-0 items-center gap-1 tabular-nums", isUrgent(attention) ? "font-semibold text-destructive" : "text-muted-foreground")}>
                    {!isUrgent(attention) && <AttentionIcon attention={attention} className="size-3.5" />}
                    {/* 放不下时文字折成两行，后面的「已处理」要整个露出来 */}
                    <span className="line-clamp-2 text-left leading-tight whitespace-normal">{attentionText(attention)}</span>
                  </span>
                </button>
                {attention.requestId !== undefined && (
                  <button
                    type="button"
                    aria-label={t("doneLabel", { code: table.code })}
                    title={t("done")}
                    disabled={busy.includes(table.id)}
                    onClick={() => handlers.resolve(table, attention.requestId!)}
                    className="flex size-11 shrink-0 items-center justify-center border-l outline-none hover:bg-brand-soft hover:text-brand focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset disabled:opacity-50"
                  >
                    <Check aria-hidden className="size-5" />
                  </button>
                )}
              </li>
            ))}
          </ul>
          {rest > 0 && (
            <button
              type="button"
              aria-expanded={showRest}
              onClick={() => setShowRest((v) => !v)}
              className="h-11 shrink-0 rounded-lg border bg-card px-3 text-sm font-medium whitespace-nowrap text-muted-foreground tabular-nums shadow-xs outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 aria-expanded:bg-muted aria-expanded:text-foreground"
            >
              {t("attentionRest", { count: rest })}
            </button>
          )}
        </section>
      )}

      <div className="flex items-center gap-2">
        <div role="group" aria-label={t("filterLabel")} className="flex min-w-0 flex-1 gap-1.5 overflow-x-auto p-0.5 [scrollbar-width:none] max-sm:[mask-image:linear-gradient(to_right,black_calc(100%-2rem),transparent)] max-sm:pr-8 sm:flex-wrap [&::-webkit-scrollbar]:hidden">
          {filters.map((f) => {
            const count = f === "all" ? floor.tables.length : counts[f];
            const active = filter === f;
            return (
              <button
                key={f}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(f)}
                className={cn(
                  "inline-flex h-11 shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-sm font-medium whitespace-nowrap outline-none select-none focus-visible:ring-3 focus-visible:ring-ring/50",
                  active ? "border-primary/40 bg-brand-soft text-brand" : "border-transparent bg-muted/75 text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                {f !== "all" && <StatusDot status={f} />}
                {f === "all" ? t("filterAll") : ts(f)}
                <span className="text-xs tabular-nums">{count}</span>
              </button>
            );
          })}
        </div>
        <button
          type="button"
          aria-pressed={soundOn}
          aria-label={tk(soundOn ? "on" : "off")}
          title={tk(soundOn ? "on" : "off")}
          onClick={toggleSound}
          className="flex size-12 shrink-0 items-center justify-center rounded-lg border bg-card outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {soundOn ? <Volume2 aria-hidden className="size-4 text-brand" /> : <VolumeOff aria-hidden className="size-4 text-muted-foreground" />}
        </button>
        <div role="group" aria-label={t("viewLabel")} className="flex shrink-0 rounded-lg border bg-card p-0.5">
          {([["list", LayoutList, t("viewList")], ["plan", MapIcon, t("viewPlan")]] as const).map(([key, Icon, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={plan === (key === "plan")}
              aria-label={label}
              title={label}
              onClick={() => setView(key)}
              className={cn(
                "flex size-11 items-center justify-center rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                plan === (key === "plan") ? "bg-brand-soft text-brand" : "text-muted-foreground hover:bg-muted",
              )}
            >
              <Icon aria-hidden className="size-4" />
            </button>
          ))}
        </div>
      </div>

      {plan ? (
        <FloorMap floor={floor} visible={new Set(visible.map((x) => x.id))} onOpen={(table) => setSheet({ kind: "table", tableId: table.id })} renderCards={grid} />
      ) : visible.length === 0 ? (
        <p className="rounded-2xl border border-dashed px-5 py-10 text-center text-sm text-muted-foreground">{t("noMatch")}</p>
      ) : (
        floor.areas.map((area) => {
          const tables = visible.filter((x) => x.areaId === area.id);
          if (tables.length === 0) return null;
          return (
            <section key={area.id} aria-labelledby={`floor-area-${area.id}`} className="space-y-2">
              <h2 id={`floor-area-${area.id}`} className="flex items-baseline gap-2 text-sm font-semibold">
                {localize(area.name, locale)}
                <span className="text-xs font-normal text-muted-foreground tabular-nums">{t("tableCount", { count: tables.length })}</span>
              </h2>
              {grid(tables)}
            </section>
          );
        })
      )}

      <FloorSheet
        sheet={sheet}
        floor={floor}
        busy={busy}
        defaultDurationMinutes={defaultDurationMinutes}
        handlers={handlers}
        renderBill={renderBill}
        renderOrders={renderOrders}
        renderAdd={renderAdd}
        canCloseUnpaid={canCloseUnpaid}
        onFloor={(f) => {
          gate.invalidate(); // 付款前发出的轮询结果作废，免得旧桌态把刚付完的桌闪回「用餐中」
          setFloor(f);
        }}
        onDismiss={() => setSheet(null)}
      />
    </div>
  );
}

const requestIds = (floor: Floor) => floor.tables.flatMap((t) => t.requests?.map((r) => r.id) ?? []);

/**
 * 桌卡上的操作。绿色按钮只给眼下该做的事：已订 → 入座，待清台 → 已清台，客人要买单 → 结账。
 * 用餐中的桌平时是描边的「结账」（照样一点就到账单）；客人叫加水 / 帮忙时多一个「已处理」，结账缩成图标。
 */
function CardAction({
  table,
  now,
  disabled,
  canBill,
  onSheet,
  onClear,
  onResolve,
}: {
  table: FloorTable;
  now: number;
  disabled: boolean;
  canBill: boolean;
  onSheet: (s: SheetState) => void;
  onClear: (table: FloorTable) => void;
  onResolve: (table: FloorTable, requestId: number) => void;
}) {
  const t = useTranslations("FloorBoard");
  // 只在用餐中的卡片上用到，那时一定有会话。
  const sessionId = table.session?.id ?? 0;
  const bill = () => onSheet({ kind: "bill", tableId: table.id, sessionId });
  const billAsked = table.requests?.some((r) => r.kind === "bill") ?? false;
  // 和卡片上的提示说的是同一条：它是「要帮忙 / 要水」时，主按钮就是点掉它。
  const [first] = tableAttention(table, now);
  const call = first?.kind === "help" || first?.kind === "water" ? first : undefined;
  if (table.state === "dining" && canBill && call && !billAsked)
    return (
      <div className="flex gap-1">
        <Button variant="outline" disabled={disabled} aria-label={t("doneLabel", { code: table.code })} className={cn("h-11 min-w-0 flex-1 gap-1 px-1", isUrgent(call) && "border-destructive")} onClick={() => onResolve(table, call.requestId!)}>
          <Check aria-hidden />
          {t("done")}
        </Button>
        <Button variant="outline" disabled={disabled} aria-label={t("bill")} title={t("bill")} className="size-11 shrink-0" onClick={bill}>
          <Receipt aria-hidden />
        </Button>
      </div>
    );
  const [Icon, label, run] =
    table.state === "dining"
      ? canBill
        ? [Receipt, t("bill"), bill]
        : [DoorClosed, t("close"), () => onSheet({ kind: "close", tableId: table.id, sessionId })]
      : table.state === "cleaning"
        ? [Brush, t("clear"), () => onClear(table)]
        : table.state === "reserved" && table.reservation
          ? [UserCheck, t("seat"), () => onSheet({ kind: "seat", tableId: table.id })]
          : [Play, t("open"), () => onSheet({ kind: "open", tableId: table.id })];
  const primary = table.state === "dining" ? billAsked : table.state !== "free";
  return (
    <Button variant={primary ? "default" : "outline"} disabled={disabled} className="h-11 w-full gap-1 px-1" onClick={run}>
      <Icon aria-hidden />
      {label}
    </Button>
  );
}
