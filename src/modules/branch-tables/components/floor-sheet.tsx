"use client";

import { ArrowRightLeft, Brush, Check, DoorClosed, ListChecks, Play, Receipt, TimerReset, TriangleAlert, UserCheck, UtensilsCrossed } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { formatDuration } from "@/lib/duration";
import { cn } from "@/lib/utils";
import { tableAttention } from "../attention";
import { EXTEND_MINUTES, type Floor, type FloorTable, type UnservedBatch } from "../board";
import { OpenForm } from "./open-form";
import { CloseConfirm, MovePicker, SeatConfirm } from "./sheet-confirms";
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
