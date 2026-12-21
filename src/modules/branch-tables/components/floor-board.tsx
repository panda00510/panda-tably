"use client";

import { Armchair, ArrowRightLeft, Brush, DoorClosed, Play, Receipt, TimerReset, UserCheck, WifiOff } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";
import { localize } from "@/i18n/localized-text";
import type { Locale } from "@/i18n/routing";
import { cn } from "@/lib/utils";
import {
  applyClear,
  applyClose,
  applyExtend,
  applyMove,
  applyOpen,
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
import { FloorSheet, type RenderBill, type SheetHandlers, type SheetState } from "./floor-sheet";
import { StatusDot, TableCard } from "./table-card";

/** 轮询间隔。ARCHITECTURE 第 2 节：3–5 秒，够用且零基础设施。 */
const POLL_MS = 4000;

// 桌卡上的操作按钮：至少 40px 高，文案变长（德语等）时折成两行而不是撑破窄卡片。
const actionButton = "h-auto min-h-10 rounded-xl py-1.5 leading-tight whitespace-normal transition-all active:scale-[0.97]";

type Filter = "all" | TableState;

/**
 * 桌态看板（平板横屏为基准）：按区域分组的桌卡网格，顶部是桌态筛选。
 * - 每 4 秒轮询 pollUrl；标签页在后台时暂停，切回来立刻补一次；连不上时保留最后的桌态并提示。
 * - 点按钮立刻在界面上改（乐观更新），服务端返回的真实桌态再覆盖；请求失败、断网则整体退回，并弹出提示。
 * - 有操作在进行时丢弃轮询结果，避免旧数据把刚改的状态闪回去。
 */
export function FloorBoard({
  initial,
  pollUrl,
  actions,
  defaultDurationMinutes,
  setupHref,
  renderBill,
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
  renderBill?: RenderBill;
  /** 经理及以上：被拒的关台可以选「不收款关台」。服务端会再校验，这里只决定显示不显示。 */
  canCloseUnpaid?: boolean;
}) {
  const t = useTranslations("FloorBoard");
  const ts = useTranslations("TableStatus");
  const locale = useLocale() as Locale;
  const format = useFormatter();
  const [floor, setFloor] = useState(initial);
  const [filter, setFilter] = useState<Filter>("all");
  const [sheet, setSheet] = useState<SheetState | null>(null);
  const [busy, setBusy] = useState<number[]>([]);
  const [offline, setOffline] = useState(false);

  const latest = useRef(floor);
  useEffect(() => {
    latest.current = floor;
  }, [floor]);
  const inflight = useRef(0); // 进行中的操作数
  const epoch = useRef(0); // 每次操作开始 / 结束都加一：轮询发出时记下它，回来时不一致就丢弃

  // ---------- 轮询 ----------
  useEffect(() => {
    let stopped = false;
    const tick = async () => {
      if (document.hidden || inflight.current > 0) return;
      const sent = epoch.current;
      try {
        const res = await fetch(pollUrl, { cache: "no-store" });
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as Floor;
        if (stopped) return;
        setOffline(false);
        if (inflight.current === 0 && epoch.current === sent) setFloor(data);
      } catch {
        if (!stopped) setOffline(true);
      }
    };
    const timer = setInterval(tick, POLL_MS);
    const onVisible = () => !document.hidden && void tick();
    document.addEventListener("visibilitychange", onVisible);
    void tick(); // 页面被切回前台（保活的页面重新挂载）时马上对一次
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [pollUrl]);

  // ---------- 操作：乐观更新 + 回滚 ----------
  const run = useCallback(
    async (table: FloorTable, optimistic: (f: Floor) => Floor, call: () => Promise<FloorActionResult>): Promise<FloorActionResult | null> => {
      const before = latest.current;
      inflight.current++;
      epoch.current++;
      setBusy((b) => [...b, table.id]);
      setFloor(optimistic(before));
      // 断网或服务器出错时 action 会直接抛错：接住它，退回操作前的桌态。
      const result = await call().catch(() => null);
      inflight.current--;
      epoch.current++;
      setBusy((b) => b.filter((_, i) => i !== b.indexOf(table.id))); // 同一张桌可能有两个请求在途，只摘掉一个
      // 还有别的操作在进行时先不覆盖，等最后一个回来（或下一次轮询）再对齐，免得把另一张桌的乐观状态闪回去。
      if (inflight.current === 0) setFloor(result ? result.floor : before);
      if (!result) toast.error(t("failed", { code: table.code }));
      return result;
    },
    [t],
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
        : r.error === "badState"
          ? t("errors.badState", { code })
          : r.error === "notFound"
            ? t("errors.notFound", { code })
            : t("errors.invalid");
    toast.error(text, { id: `floor-${table.id}` });
  };

  const handlers: SheetHandlers = {
    open: (table, input) => {
      setSheet(null);
      void run(table, (f) => applyOpen(f, table.id, input.partySize, input.durationMinutes), () => actions.open(table.id, input)).then((r) => {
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
    move: (table, toId) => {
      setSheet(null);
      const target = latest.current.tables.find((x) => x.id === toId);
      const sessionId = table.session?.id;
      if (!target || sessionId === undefined) return;
      void run(table, (f) => applyMove(f, table.id, toId), () => actions.move(sessionId, toId)).then((r) => {
        if (!r) return;
        if (r.ok) return void toast.success(t("moved", { from: table.code, to: target.code }));
        if (r.error === "booked") toast.error(t("errors.targetBooked", { code: target.code }), { id: `floor-${table.id}` });
        else if (r.error === "inUse") toast.error(t("errors.targetInUse", { code: target.code }), { id: `floor-${table.id}` });
        else explain(table, r);
      });
    },
    close: (table, force, confirmUnserved) => {
      setSheet(null);
      const sessionId = table.session?.id;
      if (sessionId === undefined) return;
      void run(table, (f) => applyClose(f, table.id), () => actions.close(sessionId, force, confirmUnserved)).then((r) => {
        if (!r || r.ok) return;
        // 有下过单没付款：回到关台面板，改为引导去结账（经理可选不收款关台）。
        if (r.error === "unpaid") setSheet({ kind: "close", tableId: table.id, unpaid: true });
        // 厨房还有没出的单（D16）：回到关台面板，列出它们，确认后才关台。
        else if (r.error === "unserved") setSheet({ kind: "close", tableId: table.id, force, unserved: r.unserved ?? [] });
        else explain(table, r);
      });
    },
    extend: (table) => {
      const sessionId = table.session?.id;
      if (sessionId === undefined) return;
      void run(table, (f) => applyExtend(f, table.id), () => actions.extend(sessionId)).then((r) => {
        if (!r) return;
        if (r.ok) return void toast.success(t("extended", { code: table.code, minutes: EXTEND_MINUTES }));
        // 后面有订座挡着：不延长，说明几点有订座。
        if (r.error === "booked")
          toast.error(r.startsAt == null ? t("errors.extendBookedUnknown", { code: table.code }) : t("errors.extendBooked", { code: table.code, time: format.dateTime(new Date(r.startsAt), "time") }), { id: `floor-${table.id}` });
        else explain(table, r);
      });
    },
    bill: (table) => setSheet({ kind: "bill", tableId: table.id }),
  };

  const clear = (table: FloorTable) => {
    const sessionId = table.session?.id;
    if (sessionId === undefined) return;
    void run(table, (f) => applyClear(f, table.id), () => actions.clear(sessionId)).then((r) => r && !r.ok && explain(table, r));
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
            <Button nativeButton={false} render={<Link href={setupHref} />} className="h-10 px-4">
              {t("emptyAction")}
            </Button>
          )
        }
      />
    );
  }

  const counts = countByState(floor.tables);
  const totalTables = floor.tables.length;
  const visible = filter === "all" ? floor.tables : floor.tables.filter((x) => x.state === filter);
  const filters: Filter[] = ["all", ...TABLE_STATES];

  return (
    <div className="space-y-5">
      {offline && (
        <p role="status" className="flex items-center gap-2 rounded-xl border border-status-dining/40 bg-status-dining-soft px-3.5 py-2.5 text-sm text-status-dining-foreground">
          <WifiOff aria-hidden className="size-4 shrink-0" />
          {t("offline")}
        </p>
      )}

      {/* 实时桌态占比条 + 移动端横向滑块筛选栏 */}
      <div className="space-y-3 rounded-2xl border bg-card p-3.5 shadow-xs sm:p-4">
        <div aria-hidden className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted">
          {(["dining", "reserved", "cleaning", "free"] as const).map((s) => {
            const pct = totalTables > 0 ? (counts[s] / totalTables) * 100 : 0;
            if (pct === 0) return null;
            return (
              <span
                key={s}
                className={cn(
                  "h-full transition-all duration-300",
                  s === "dining" && "bg-status-dining",
                  s === "reserved" && "bg-status-reserved",
                  s === "cleaning" && "bg-status-cleaning",
                  s === "free" && "bg-status-free/30",
                )}
                style={{ width: `${pct}%` }}
              />
            );
          })}
        </div>

        <div
          role="group"
          aria-label={t("filterLabel")}
          className="-mx-3.5 flex snap-x gap-2 overflow-x-auto px-3.5 pb-0.5 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-0 sm:pb-0 [&::-webkit-scrollbar]:hidden"
        >
          {filters.map((f) => {
            const count = f === "all" ? totalTables : counts[f];
            const active = filter === f;
            return (
              <button
                key={f}
                type="button"
                aria-pressed={active}
                onClick={() => setFilter(f)}
                className={cn(
                  "inline-flex h-10 shrink-0 snap-start items-center gap-2 rounded-xl border px-3.5 text-sm font-medium transition-all duration-150 outline-none select-none active:scale-[0.97] focus-visible:ring-3 focus-visible:ring-ring/50",
                  active
                    ? "border-primary/40 bg-brand-soft text-brand shadow-xs ring-1 ring-primary/15"
                    : "border-transparent bg-muted/75 text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                {f !== "all" && <StatusDot status={f} />}
                {f === "all" ? t("filterAll") : ts(f)}
                <span
                  className={cn(
                    "rounded-full px-1.5 py-0.5 text-xs tabular-nums",
                    active ? "bg-primary text-primary-foreground" : "bg-background/80 text-muted-foreground",
                  )}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {visible.length === 0 ? (
        <p className="rounded-xl border border-dashed px-5 py-10 text-center text-sm text-muted-foreground">{t("noMatch")}</p>
      ) : (
        floor.areas.map((area) => {
          const tables = visible.filter((x) => x.areaId === area.id);
          if (tables.length === 0) return null;
          return (
            <section key={area.id} aria-labelledby={`floor-area-${area.id}`} className="space-y-3">
              <h2 id={`floor-area-${area.id}`} className="flex items-baseline gap-2 text-sm font-semibold">
                {localize(area.name, locale)}
                <span className="text-xs font-normal text-muted-foreground tabular-nums">{t("tableCount", { count: tables.length })}</span>
              </h2>
              <ul className="grid grid-cols-[repeat(auto-fill,minmax(9.5rem,1fr))] gap-3">
                {tables.map((table) => {
                  const pending = busy.includes(table.id) || table.session?.id === OPTIMISTIC_SESSION_ID;
                  return (
                    <li key={table.id} className="flex">
                      <TableCard
                        table={table}
                        now={floor.now}
                        busy={pending}
                        className="w-full"
                        actions={<CardActions table={table} disabled={pending} canBill={renderBill !== undefined} onSheet={setSheet} onClear={clear} onExtend={handlers.extend} />}
                      />
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })
      )}

      <FloorSheet
        sheet={sheet}
        floor={floor}
        defaultDurationMinutes={defaultDurationMinutes}
        handlers={handlers}
        renderBill={renderBill}
        canCloseUnpaid={canCloseUnpaid}
        onFloor={(f) => {
          epoch.current++; // 付款前发出的轮询结果作废，免得旧桌态把刚付完的桌闪回「用餐中」
          setFloor(f);
        }}
        onDismiss={() => setSheet(null)}
      />
    </div>
  );
}

function CardActions({
  table,
  disabled,
  canBill,
  onSheet,
  onClear,
  onExtend,
}: {
  table: FloorTable;
  disabled: boolean;
  canBill: boolean;
  onSheet: (s: SheetState) => void;
  onClear: (table: FloorTable) => void;
  onExtend: (table: FloorTable) => void;
}) {
  const t = useTranslations("FloorBoard");
  if (table.state === "dining")
    return (
      <div className="grid grid-cols-2 gap-2">
        {canBill && (
          <Button disabled={disabled} className={cn(actionButton, "col-span-2")} onClick={() => onSheet({ kind: "bill", tableId: table.id })}>
            <Receipt aria-hidden />
            {t("bill")}
          </Button>
        )}
        <Button variant="outline" disabled={disabled} className={cn(actionButton, "px-2")} onClick={() => onSheet({ kind: "move", tableId: table.id })}>
          <ArrowRightLeft aria-hidden />
          {t("move")}
        </Button>
        <Button variant="outline" disabled={disabled} className={cn(actionButton, "px-2")} onClick={() => onSheet({ kind: "close", tableId: table.id })}>
          <DoorClosed aria-hidden />
          {t("close")}
        </Button>
        {table.session?.expectedEndAt != null && (
          <Button variant="ghost" disabled={disabled} className={cn(actionButton, "col-span-2 min-h-9 px-2 text-muted-foreground")} onClick={() => onExtend(table)}>
            <TimerReset aria-hidden />
            {t("extend", { minutes: EXTEND_MINUTES })}
          </Button>
        )}
      </div>
    );
  if (table.state === "cleaning")
    return (
      <Button disabled={disabled} className={cn(actionButton, "w-full")} onClick={() => onClear(table)}>
        <Brush aria-hidden />
        {t("clear")}
      </Button>
    );
  if (table.state === "reserved" && table.reservation)
    return (
      <Button disabled={disabled} className={cn(actionButton, "w-full")} onClick={() => onSheet({ kind: "seat", tableId: table.id })}>
        <UserCheck aria-hidden />
        {t("seat")}
      </Button>
    );
  return (
    <Button variant="outline" disabled={disabled} className={cn(actionButton, "w-full")} onClick={() => onSheet({ kind: "open", tableId: table.id })}>
      <Play aria-hidden />
      {t("open")}
    </Button>
  );
}
