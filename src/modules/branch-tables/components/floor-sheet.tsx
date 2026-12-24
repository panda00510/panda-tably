"use client";

import { ArrowRightLeft, Brush, Check, DoorClosed, ListChecks, Minus, Play, Plus, Receipt, TimerReset, TriangleAlert, UserCheck, UtensilsCrossed } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useId, useState, type ReactNode } from "react";
import { FormField } from "@/components/form-section";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { localize } from "@/i18n/localized-text";
import type { Locale } from "@/i18n/routing";
import { formatDuration } from "@/lib/duration";
import { cn } from "@/lib/utils";
import { tableAttention } from "../attention";
import { EXTEND_MINUTES, seatsLabel, type Floor, type FloorTable, type UnservedBatch } from "../board";
import { TableStatusBadge, useAttentionText } from "./table-card";

/** 看板上打开的操作面板：桌台详情（点卡片）、开台（可带「这张桌几点有订座」的提示）、换桌、关台确认、结账、已点的菜、员工代点。 */
export type SheetState =
  | { kind: "table"; tableId: number }
  | { kind: "open"; tableId: number; booked?: { startsAt: number | null } }
  | { kind: "seat"; tableId: number }
  | { kind: "move"; tableId: number }
  | { kind: "close"; tableId: number; unpaid?: boolean; /** 厨房还没出的单（D16）：列出来，确认后才关台。force：经理的「不收款关台」确认要带着。 */ unserved?: UnservedBatch[]; force?: boolean }
  | { kind: "bill"; tableId: number }
  | { kind: "orders"; tableId: number }
  | { kind: "add"; tableId: number };

/** 别的模块的面板由页面注入（branch-tables 不认识 billing 和 qr-ordering）：拿到这桌的会话，返回面板内容。 */
export type RenderPanel = (ctx: { table: FloorTable; sessionId: number; onFloor: (floor: Floor) => void; onDismiss: () => void; show: (sheet: SheetState) => void }) => ReactNode;

export type SheetHandlers = {
  /** 换到另一个面板。 */
  show: (sheet: SheetState) => void;
  clear: (table: FloorTable) => void;
  open: (table: FloorTable, input: { partySize: number | null; durationMinutes: number }) => void;
  seat: (table: FloorTable) => void;
  /** 已订的桌，客人其实是散客：改走散客开台。 */
  walkIn: (table: FloorTable) => void;
  move: (table: FloorTable, toTableId: number) => void;
  close: (table: FloorTable, force?: boolean, confirmUnserved?: boolean) => void;
  /** 延长用餐 30 分钟（D9）。 */
  extend: (table: FloorTable) => void;
  /** 关台被拒（有未付款的单）后，改去结账。 */
  bill: (table: FloorTable) => void;
  /** 客人的请求标为已处理（D31）。 */
  resolve: (table: FloorTable, requestId: number) => void;
};

const MIN_SHORTEN = 15; // 比这更短的空档不值得开台，只提示换桌（和服务端 durationMinutes 下限一致）
const selectClass =
  "h-11 w-full rounded-lg border border-input bg-background px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

export function FloorSheet({
  sheet,
  floor,
  defaultDurationMinutes,
  handlers,
  renderBill,
  renderOrders,
  renderAdd,
  canCloseUnpaid,
  onFloor,
  onDismiss,
}: {
  sheet: SheetState | null;
  floor: Floor;
  defaultDurationMinutes: number;
  handlers: SheetHandlers;
  renderBill?: RenderPanel;
  renderOrders?: RenderPanel;
  renderAdd?: RenderPanel;
  /** 经理及以上：可以不收款关台。 */
  canCloseUnpaid: boolean;
  onFloor: (floor: Floor) => void;
  onDismiss: () => void;
}) {
  const t = useTranslations("FloorBoard");
  // 关闭动画播放期间 sheet 已经是 null，内容还要留着，否则面板会先变成一片空白再滑走。
  const [last, setLast] = useState(sheet);
  if (sheet && sheet !== last) setLast(sheet);
  const view = sheet ?? last;
  const table = view ? floor.tables.find((x) => x.id === view.tableId) : undefined;
  return (
    <Sheet open={sheet !== null && table !== undefined} onOpenChange={(open) => !open && onDismiss()}>
      <SheetContent side="right" closeLabel={t("closePanel")} className={cn("data-[side=right]:w-full", view?.kind === "add" ? "data-[side=right]:sm:max-w-3xl" : view?.kind === "bill" || view?.kind === "orders" ? "data-[side=right]:sm:max-w-md" : "data-[side=right]:sm:max-w-sm")}>
        {view && table && (
          // key：换了桌或换了操作就重新挂载，表单草稿不会带到下一次。
          <div key={`${view.kind}-${table.id}`} className="flex min-h-0 flex-1 flex-col">
            {view.kind === "table" && <TableDetails table={table} now={floor.now} handlers={handlers} canBill={renderBill !== undefined} canSeeOrders={renderOrders !== undefined} canAdd={renderAdd !== undefined} />}
            {view.kind === "open" && (
              <OpenForm table={table} now={floor.now} booked={view.booked} defaultDurationMinutes={defaultDurationMinutes} onSubmit={(input) => handlers.open(table, input)} onCancel={onDismiss} />
            )}
            {view.kind === "seat" && <SeatConfirm table={table} onConfirm={() => handlers.seat(table)} onWalkIn={() => handlers.walkIn(table)} onCancel={onDismiss} />}
            {view.kind === "move" && <MovePicker table={table} floor={floor} onPick={(id) => handlers.move(table, id)} />}
            {view.kind === "close" && (
              <CloseConfirm
                table={table}
                now={floor.now}
                unpaid={view.unpaid === true}
                unserved={view.unserved}
                canForce={canCloseUnpaid}
                onConfirm={() => handlers.close(table)}
                onForce={() => handlers.close(table, true)}
                onConfirmUnserved={() => handlers.close(table, view.force, true)}
                onBill={() => handlers.bill(table)}
                onCancel={onDismiss}
              />
            )}
            {(view.kind === "bill" || view.kind === "orders" || view.kind === "add") &&
              table.session &&
              { bill: renderBill, orders: renderOrders, add: renderAdd }[view.kind]?.({ table, sessionId: table.session.id, onFloor, onDismiss, show: handlers.show })}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function OpenForm({
  table,
  now,
  booked,
  defaultDurationMinutes,
  onSubmit,
  onCancel,
}: {
  table: FloorTable;
  now: number;
  booked?: { startsAt: number | null };
  defaultDurationMinutes: number;
  onSubmit: (input: { partySize: number | null; durationMinutes: number }) => void;
  onCancel: () => void;
}) {
  const t = useTranslations("FloorBoard");
  const format = useFormatter();
  const td = useTranslations("Duration");
  const uid = useId();
  // 默认人数 = 这张桌最常见的一拨：2 位，小桌 / 大桌按容量收进范围里。点开台、点确认就能开。
  const [guests, setGuests] = useState(String(Math.min(Math.max(2, table.capacityMin), table.capacityMax)));
  const step = (by: number) => setGuests((g) => String(Math.min(100, Math.max(1, (/^\d+$/.test(g.trim()) ? Number(g) : 0) + by))));
  const [duration, setDuration] = useState(String(defaultDurationMinutes));
  const [submitted, setSubmitted] = useState(false);

  const options = [...new Set([45, 60, 90, 120, 150, 180, defaultDurationMinutes])].sort((a, b) => a - b);
  const guestsInvalid = guests.trim() !== "" && !(/^\d{1,3}$/.test(guests.trim()) && Number(guests) >= 1 && Number(guests) <= 100);
  // 冲突提示里的「缩短到订座前」：只有订座还没开始、且空档够长才给。
  const gap = booked?.startsAt != null ? Math.floor((booked.startsAt - now) / 60_000) : null;
  const canShorten = gap !== null && gap >= MIN_SHORTEN;

  const submit = (durationMinutes: number) => {
    setSubmitted(true);
    if (guestsInvalid) return;
    onSubmit({ partySize: guests.trim() === "" ? null : Number(guests), durationMinutes });
  };

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        submit(Number(duration));
      }}
      className="flex min-h-0 flex-1 flex-col"
    >
      <SheetHeader className="pr-14">
        <SheetTitle>{t("openTitle", { code: table.code })}</SheetTitle>
        <SheetDescription>{t("openBody", { seats: seatsLabel(table) })}</SheetDescription>
      </SheetHeader>
      <div className="flex-1 space-y-4 overflow-y-auto px-4">
        {booked && (
          <div role="alert" className="space-y-2 rounded-lg border border-status-reserved/40 bg-status-reserved-soft p-3 text-sm text-status-reserved-foreground">
            <p>
              {booked.startsAt === null
                ? t("bookedUnknown", { code: table.code })
                : booked.startsAt <= now
                  ? t("bookedNow", { code: table.code })
                  : t("bookedLater", { code: table.code, time: format.dateTime(new Date(booked.startsAt), "time") })}
            </p>
            {canShorten && (
              <Button type="button" variant="outline" className="h-10 w-full" onClick={() => submit(gap)}>
                {t("seatShorter", { duration: formatDuration(td, gap) })}
              </Button>
            )}
          </div>
        )}
        <FormField id={`${uid}-guests`} label={t("guests")} hint={t("guestsHint")} error={submitted && guestsInvalid && t("guestsInvalid")}>
          <div className="flex gap-2">
            <Button type="button" variant="outline" className="size-11" aria-label={t("guestsLess")} onClick={() => step(-1)}>
              <Minus aria-hidden />
            </Button>
            <Input
              id={`${uid}-guests`}
              inputMode="numeric"
              autoComplete="off"
              value={guests}
              onChange={(e) => setGuests(e.target.value)}
              aria-invalid={submitted && guestsInvalid ? true : undefined}
              className="h-11 flex-1 text-center text-base tabular-nums"
            />
            <Button type="button" variant="outline" className="size-11" aria-label={t("guestsMore")} onClick={() => step(1)}>
              <Plus aria-hidden />
            </Button>
          </div>
        </FormField>
        <FormField id={`${uid}-duration`} label={t("duration")} hint={t("durationHint")}>
          <select id={`${uid}-duration`} value={duration} onChange={(e) => setDuration(e.target.value)} className={selectClass}>
            {options.map((m) => (
              <option key={m} value={m}>
                {formatDuration(td, m)}
              </option>
            ))}
          </select>
        </FormField>
      </div>
      <SheetFooter>
        <Button type="submit" className="h-11">
          {t("openAction")}
        </Button>
        <Button type="button" variant="ghost" className="h-11" onClick={onCancel}>
          {t("cancel")}
        </Button>
      </SheetFooter>
    </form>
  );
}

/** 桌台详情：这桌现在的情况和全部操作。桌卡上只放一个主操作，其余都在这里。 */
function TableDetails({ table, now, handlers, canBill, canSeeOrders, canAdd }: { table: FloorTable; now: number; handlers: SheetHandlers; canBill: boolean; canSeeOrders: boolean; canAdd: boolean }) {
  const t = useTranslations("FloorBoard");
  const td = useTranslations("Duration");
  const format = useFormatter();
  const attentionText = useAttentionText();
  const { session, state } = table;
  const time = (ms: number) => format.dateTime(new Date(ms), "clock");
  const ago = (ms: number) => formatDuration(td, (now - ms) / 60_000);
  const booking = table.reservation;
  const note = state === "dining" ? table.seated?.note : booking?.note;
  // 临时的乐观会话还没有真实 id：等服务端回来再让点。
  const pending = session !== null && session.id < 0;

  const rows: [string, string][] = [];
  if (state === "dining" && session) {
    if (table.seated) rows.push([t("seatGuest"), table.seated.guestName]);
    if (session.partySize !== null) rows.push([t("detailsParty"), String(session.partySize)]);
    rows.push([t("detailsSeated"), time(session.openedAt)], [t("detailsFor"), ago(session.openedAt)]);
    if (session.expectedEndAt !== null) rows.push([t("detailsUntil"), time(session.expectedEndAt)]);
  }
  if (state === "cleaning" && session?.closedAt != null) rows.push([t("detailsLeft"), time(session.closedAt)], [t("detailsSince"), ago(session.closedAt)]);
  if (table.nextReservationAt !== null) {
    // 超过 12 小时的带上日期，免得把明天的当成今天的。
    const at = table.nextReservationAt;
    const when = at - now < 12 * 3_600_000 ? time(at) : `${format.dateTime(new Date(at), "date")} ${time(at)}`;
    rows.push([t("detailsNext"), booking ? `${when} · ${t("reservedBy", { name: booking.guestName, count: booking.partySize })}` : when]);
  }

  const action = "h-11 w-full";
  return (
    <>
      <SheetHeader className="pr-14">
        <SheetTitle className="flex items-center gap-2 text-xl tabular-nums">
          {table.code}
          <TableStatusBadge status={state} />
        </SheetTitle>
        <SheetDescription>{t("seats", { count: table.capacityMax })}</SheetDescription>
      </SheetHeader>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4">
        {tableAttention(table, now).map((a) => (
          <div key={a.kind} className="rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">
            <p className="flex items-center gap-2 font-semibold text-destructive">
              <TriangleAlert aria-hidden className="size-4 shrink-0" />
              {attentionText(a)}
            </p>
            <p className="mt-1">{t(`attentionHint.${a.kind}`)}</p>
            {a.requestId !== undefined && (
              <Button type="button" variant="outline" className="mt-2 h-11 w-full" onClick={() => handlers.resolve(table, a.requestId!)}>
                <Check aria-hidden />
                {t("done")}
              </Button>
            )}
          </div>
        ))}
        {rows.length > 0 && (
          <dl className="space-y-2 rounded-lg border bg-muted/40 p-3 text-sm">
            {rows.map(([label, value]) => (
              <div key={label} className="flex justify-between gap-3">
                <dt className="shrink-0 text-muted-foreground">{label}</dt>
                <dd className="min-w-0 text-right font-medium break-words tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
        )}
        {note && (
          <div className="rounded-lg border p-3 text-sm">
            <p className="text-muted-foreground">{t("seatNote")}</p>
            <p className="font-medium break-words whitespace-pre-wrap">{note}</p>
          </div>
        )}
      </div>
      <SheetFooter>
        {state === "dining" && (
          <>
            <div className="grid grid-cols-2 gap-2">
              {canAdd && (
                <Button type="button" variant="outline" className={action} disabled={pending} onClick={() => handlers.show({ kind: "add", tableId: table.id })}>
                  <UtensilsCrossed aria-hidden />
                  {t("addDishes")}
                </Button>
              )}
              {canSeeOrders && (
                <Button type="button" variant="outline" className={action} disabled={pending} onClick={() => handlers.show({ kind: "orders", tableId: table.id })}>
                  <ListChecks aria-hidden />
                  {t("orders")}
                </Button>
              )}
            </div>
            {canBill && (
              <Button type="button" variant={table.requests?.some((r) => r.kind === "bill") ? "default" : "outline"} className={action} disabled={pending} onClick={() => handlers.bill(table)}>
                <Receipt aria-hidden />
                {t("bill")}
              </Button>
            )}
            <div className="grid grid-cols-2 gap-2">
              <Button type="button" variant="outline" className={action} disabled={pending} onClick={() => handlers.show({ kind: "move", tableId: table.id })}>
                <ArrowRightLeft aria-hidden />
                {t("move")}
              </Button>
              <Button type="button" variant="outline" className={action} disabled={pending} onClick={() => handlers.show({ kind: "close", tableId: table.id })}>
                <DoorClosed aria-hidden />
                {t("close")}
              </Button>
            </div>
            {session?.expectedEndAt != null && (
              <Button type="button" variant="ghost" className={action} disabled={pending} onClick={() => handlers.extend(table)}>
                <TimerReset aria-hidden />
                {t("extend", { minutes: EXTEND_MINUTES })}
              </Button>
            )}
          </>
        )}
        {state === "cleaning" && (
          <Button type="button" className={action} disabled={pending} onClick={() => handlers.clear(table)}>
            <Brush aria-hidden />
            {t("clear")}
          </Button>
        )}
        {state === "reserved" && booking && (
          <Button type="button" className={action} onClick={() => handlers.show({ kind: "seat", tableId: table.id })}>
            <UserCheck aria-hidden />
            {t("seat")}
          </Button>
        )}
        {(state === "free" || state === "reserved") && (
          <Button type="button" variant={state === "reserved" && booking ? "outline" : "default"} className={action} onClick={() => handlers.walkIn(table)}>
            <Play aria-hidden />
            {t(state === "reserved" ? "walkIn" : "open")}
          </Button>
        )}
      </SheetFooter>
    </>
  );
}

function SeatConfirm({ table, onConfirm, onWalkIn, onCancel }: { table: FloorTable; onConfirm: () => void; onWalkIn: () => void; onCancel: () => void }) {
  const t = useTranslations("FloorBoard");
  const format = useFormatter();
  const r = table.reservation;
  return (
    <>
      <SheetHeader className="pr-14">
        <SheetTitle>{t("seatTitle", { code: table.code })}</SheetTitle>
        <SheetDescription>{t("seatBody")}</SheetDescription>
      </SheetHeader>
      <div className="flex-1 space-y-3 overflow-y-auto px-4">
        {r && (
          <dl className="space-y-2 rounded-lg border bg-muted/40 p-3 text-sm">
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{t("seatGuest")}</dt>
              <dd className="min-w-0 text-right font-medium break-words">{r.guestName}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{t("seatParty")}</dt>
              <dd className="font-medium tabular-nums">{r.partySize}</dd>
            </div>
            <div className="flex justify-between gap-3">
              <dt className="text-muted-foreground">{t("seatTime")}</dt>
              <dd className="font-medium tabular-nums">{format.dateTime(new Date(r.startAt), "clock")}</dd>
            </div>
            {r.note && (
              <div className="space-y-1 border-t pt-2">
                <dt className="text-muted-foreground">{t("seatNote")}</dt>
                <dd className="font-medium break-words whitespace-pre-wrap">{r.note}</dd>
              </div>
            )}
          </dl>
        )}
      </div>
      <SheetFooter>
        <Button type="button" className="h-11" onClick={onConfirm}>
          {t("seatAction")}
        </Button>
        <Button type="button" variant="outline" className="h-11" onClick={onWalkIn}>
          {t("seatWalkIn")}
        </Button>
        <Button type="button" variant="ghost" className="h-11" onClick={onCancel}>
          {t("cancel")}
        </Button>
      </SheetFooter>
    </>
  );
}

function MovePicker({ table, floor, onPick }: { table: FloorTable; floor: Floor; onPick: (toTableId: number) => void }) {
  const t = useTranslations("FloorBoard");
  const locale = useLocale() as Locale;
  const party = table.session?.partySize ?? null;
  const areaName = new Map(floor.areas.map((a) => [a.id, localize(a.name, locale)]));
  // 坐得下的排前面，同样坐得下的优先小桌（别把大桌浪费给两个人）。
  const fits = (x: FloorTable) => party === null || x.capacityMax >= party;
  const candidates = floor.tables
    .filter((x) => x.state === "free" && x.id !== table.id)
    .sort((a, b) => Number(!fits(a)) - Number(!fits(b)) || a.capacityMax - b.capacityMax || a.code.localeCompare(b.code, "en", { numeric: true }));

  return (
    <>
      <SheetHeader className="pr-14">
        <SheetTitle>{t("moveTitle", { code: table.code })}</SheetTitle>
        <SheetDescription>{t("moveBody")}</SheetDescription>
      </SheetHeader>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        {candidates.length === 0 ? (
          <p className="rounded-2xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">{t("moveNone")}</p>
        ) : (
          <ul className="grid grid-cols-2 gap-2">
            {candidates.map((x) => (
              <li key={x.id}>
                <button
                  type="button"
                  onClick={() => onPick(x.id)}
                  className={cn(
                    "flex min-h-16 w-full flex-col items-start justify-center gap-0.5 rounded-lg border bg-card px-3 py-2 text-left outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50",
                    !fits(x) && "text-muted-foreground",
                  )}
                >
                  <span className="text-base font-semibold tabular-nums">{x.code}</span>
                  <span className="max-w-full truncate text-xs text-muted-foreground">
                    {t("seats", { count: x.capacityMax })} · {areaName.get(x.areaId)}
                  </span>
                  {!fits(x) && <span className="text-xs font-medium">{t("tooSmall")}</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}

function CloseConfirm({
  table,
  now,
  unpaid,
  unserved,
  canForce,
  onConfirm,
  onForce,
  onConfirmUnserved,
  onBill,
  onCancel,
}: {
  table: FloorTable;
  now: number;
  unpaid: boolean;
  unserved?: UnservedBatch[];
  canForce: boolean;
  onConfirm: () => void;
  onForce: () => void;
  onConfirmUnserved: () => void;
  onBill: () => void;
  onCancel: () => void;
}) {
  const t = useTranslations("FloorBoard");
  const locale = useLocale() as Locale;
  const format = useFormatter();
  const td = useTranslations("Duration");
  const duration = formatDuration(td, table.session ? (now - table.session.openedAt) / 60_000 : 0);
  // 服务端说「有未付款的单」：主操作改成去结账；经理另有「不收款关台」。
  // 厨房还有没出的单（D16）：列出来，确认后才关台。
  if (unserved && unserved.length > 0)
    return (
      <>
        <SheetHeader className="pr-14">
          <SheetTitle>{t("unservedTitle", { code: table.code, count: unserved.length })}</SheetTitle>
          <SheetDescription>{t("unservedBody")}</SheetDescription>
        </SheetHeader>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4">
          <ul className="space-y-2">
            {unserved.map((b) => (
              <li key={b.id} className="rounded-lg border bg-muted/40 p-3 text-sm">
                <p className="mb-1.5 flex justify-between gap-3 text-xs font-medium text-muted-foreground">
                  <span>{t("unservedRound", { seq: b.seq })}</span>
                  <span className="tabular-nums">{format.dateTime(new Date(b.createdAt), "clock")}</span>
                </p>
                <ul className="space-y-0.5">
                  {b.lines.map((l, i) => (
                    <li key={i} className="flex gap-2">
                      <span className="w-8 shrink-0 text-right font-medium tabular-nums">{l.quantity}×</span>
                      <span className="min-w-0 break-words">{localize(l.name, locale)}</span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </div>
        <SheetFooter>
          <Button type="button" variant="outline" className="h-11 text-destructive" onClick={onConfirmUnserved}>
            {t("unservedConfirm")}
          </Button>
          <Button type="button" className="h-11" onClick={onCancel}>
            {t("keepOpen")}
          </Button>
        </SheetFooter>
      </>
    );
  if (unpaid)
    return (
      <>
        <SheetHeader className="pr-14">
          <SheetTitle>{t("unpaidTitle", { code: table.code })}</SheetTitle>
          <SheetDescription>{canForce ? t("unpaidBodyManager") : t("unpaidBody")}</SheetDescription>
        </SheetHeader>
        <SheetFooter>
          <Button type="button" className="h-11" onClick={onBill}>
            {t("bill")}
          </Button>
          {canForce && (
            <Button type="button" variant="outline" className="h-11 text-destructive" onClick={onForce}>
              {t("closeUnpaidAction")}
            </Button>
          )}
          <Button type="button" variant="ghost" className="h-11" onClick={onCancel}>
            {t("keepOpen")}
          </Button>
        </SheetFooter>
      </>
    );
  return (
    <>
      <SheetHeader className="pr-14">
        <SheetTitle>{t("closeTitle", { code: table.code })}</SheetTitle>
        <SheetDescription>{t("closeBody", { duration })}</SheetDescription>
      </SheetHeader>
      <SheetFooter>
        <Button type="button" className="h-11" onClick={onConfirm}>
          {t("closeAction")}
        </Button>
        <Button type="button" variant="ghost" className="h-11" onClick={onCancel}>
          {t("keepOpen")}
        </Button>
      </SheetFooter>
    </>
  );
}
