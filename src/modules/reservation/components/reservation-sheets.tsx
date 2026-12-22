"use client";

import { Loader2 } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { localize } from "@/i18n/localized-text";
import type { Locale } from "@/i18n/routing";
import { isAnonymisedPhone } from "@/lib/anonymised";
import { cn } from "@/lib/utils";
import { isOpen, type ReservationActions, type ReservationDetails, type ReservationNotifies, type ReservationView, type TableOption } from "../manage-types";
import { BookingActions } from "./reservation-list";
import { EditPanel, NewPanel, NotNotified, type Prefill } from "./reservation-forms";
import { DatePicker } from "./slot-picker";
import { StatusBadge } from "./status-badge";

/** 列表上打开的操作面板。conflict：改约时新时间刚被订走，带上附近仍可订的起点。 */
export type SheetState =
  | { kind: "new"; prefill?: Prefill }
  | { kind: "view"; id: number }
  | { kind: "edit"; id: number }
  | { kind: "time"; id: number; conflict?: { alternatives: number[] } }
  | { kind: "table"; id: number }
  | { kind: "cancel"; id: number }
  | { kind: "noShow"; id: number };

export type SheetHandlers = {
  /** 代客订座成功：面板自己调了 server action，这里只收最新的当天列表。 */
  created: (rows: ReservationView[]) => void;
  update: (r: ReservationView, details: ReservationDetails) => void;
  changeTime: (r: ReservationView, startAt: number) => void;
  changeTable: (r: ReservationView, table: TableOption) => void;
  cancel: (r: ReservationView) => void;
  noShow: (r: ReservationView) => void;
};

/** 日历日 "YYYY-MM-DD" 在门店时区里的显示：用 UTC 格式化，浏览器所在时区不会让日期错一天。 */
const dayOf = (ms: number, timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));

export function ReservationSheets({
  sheet,
  rows,
  date,
  today,
  now,
  timeZone,
  actions,
  notifies,
  handlers,
  onSeat,
  onSheet,
  onDismiss,
}: {
  sheet: SheetState | null;
  rows: ReservationView[];
  /** 列表当前看的营业日：代客订座默认选这一天。 */
  date: string;
  /** 门店本地的今天（自然日）：日期选择从这天起。 */
  today: string;
  now: number;
  timeZone: string;
  actions: Pick<ReservationActions, "slotsFor" | "tablesFor" | "create" | "slotsForNew">;
  notifies: ReservationNotifies;
  handlers: SheetHandlers;
  onSeat: (r: ReservationView) => void;
  onSheet: (s: SheetState) => void;
  onDismiss: () => void;
}) {
  const t = useTranslations("Reservations");
  // 关闭动画播放期间 sheet 已经是 null，内容还要留着，否则面板会先变成一片空白再滑走。
  const [last, setLast] = useState(sheet);
  if (sheet && sheet !== last) setLast(sheet);
  const view = sheet ?? last;
  const r = view && view.kind !== "new" ? rows.find((x) => x.id === view.id) : undefined;
  return (
    <Sheet open={sheet !== null && (sheet.kind === "new" || r !== undefined)} onOpenChange={(open) => !open && onDismiss()}>
      <SheetContent side="right" closeLabel={t("closePanel")} className="data-[side=right]:w-full data-[side=right]:sm:max-w-sm">
        {view?.kind === "new" && (
          <div key="new" className="flex min-h-0 flex-1 flex-col">
            <NewPanel prefill={view.prefill} date={date} today={today} timeZone={timeZone} actions={actions} notifiesGuest={notifies.confirmed} onCreated={handlers.created} onCancel={onDismiss} />
          </div>
        )}
        {view && view.kind !== "new" && r && (
          // key：换了预订或换了操作就重新挂载，草稿不会带到下一次。
          <div key={`${view.kind}-${r.id}`} className="flex min-h-0 flex-1 flex-col">
            {view.kind === "view" && <ViewPanel r={r} now={now} timeZone={timeZone} onSeat={onSeat} onSheet={onSheet} />}
            {view.kind === "edit" && <EditPanel r={r} onSave={(d) => handlers.update(r, d)} onCancel={onDismiss} />}
            {view.kind === "time" && (
              <TimePanel r={r} notifiesGuest={notifies.rescheduled} today={today} timeZone={timeZone} conflict={view.conflict} slotsFor={actions.slotsFor} onPick={(ms) => handlers.changeTime(r, ms)} onCancel={onDismiss} />
            )}
            {view.kind === "table" && <TablePanel r={r} tablesFor={actions.tablesFor} onPick={(o) => handlers.changeTable(r, o)} />}
            {view.kind === "cancel" && (
              <Confirm title={t("cancelTitle", { name: r.guestName })} body={t(notifies.cancelled ? "cancelBody" : "cancelBodyManual")} call={notifies.cancelled ? undefined : r.phone} action={t("cancelAction")} keep={t("keepBooking")} destructive onConfirm={() => handlers.cancel(r)} onCancel={onDismiss} />
            )}
            {view.kind === "noShow" && (
              <Confirm title={t("noShowTitle", { name: r.guestName })} body={t("noShowBody")} action={t("noShowAction")} keep={t("keepBooking")} destructive onConfirm={() => handlers.noShow(r)} onCancel={onDismiss} />
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

/** 时间轴上点开一条预订：详情 + 和列表行一样的操作。 */
function ViewPanel({ r, now, timeZone, onSeat, onSheet }: { r: ReservationView; now: number; timeZone: string; onSeat: (r: ReservationView) => void; onSheet: (s: SheetState) => void }) {
  const t = useTranslations("Reservations");
  const format = useFormatter();
  const time = (ms: number) => format.dateTime(new Date(ms), "time", { timeZone });
  return (
    <>
      <SheetHeader className="pr-14">
        <SheetTitle>{r.guestName}</SheetTitle>
        <SheetDescription>
          {time(r.startAt)} {t("until", { time: time(r.endAt) })} · {t("party", { count: r.partySize })} · {r.table ? t("tableCode", { code: r.table.code }) : t("noTable")}
        </SheetDescription>
      </SheetHeader>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 pb-4">
        <StatusBadge r={r} now={now} />
        {!isAnonymisedPhone(r.phone) && <p className="text-sm tabular-nums">{r.phone}</p>}
        {r.note && <p className="rounded-lg bg-muted p-3 text-sm break-words whitespace-pre-wrap">{r.note}</p>}
        {isOpen(r) && (
          <div className="flex flex-wrap items-center gap-2 border-t pt-3">
            <BookingActions r={r} late={now > r.startAt} busy={false} onSeat={onSeat} onSheet={onSheet} />
          </div>
        )}
      </div>
    </>
  );
}

export function Confirm({
  title,
  body,
  action,
  keep,
  destructive,
  call,
  onConfirm,
  onCancel,
}: {
  title: string;
  body: string;
  action: string;
  keep: string;
  destructive?: boolean;
  /** 通知发不出去时：要员工打给客人的号码。 */
  call?: string;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <>
      <SheetHeader className="pr-14">
        <SheetTitle>{title}</SheetTitle>
        <SheetDescription>{body}</SheetDescription>
      </SheetHeader>
      <div className="flex-1 px-4">{call && <NotNotified phone={call} />}</div>
      <SheetFooter>
        <Button type="button" variant={destructive ? "destructive" : "default"} className="h-11" onClick={onConfirm}>
          {action}
        </Button>
        <Button type="button" variant="ghost" className="h-11" onClick={onCancel}>
          {keep}
        </Button>
      </SheetFooter>
    </>
  );
}

type Slots = { date: string; times: number[] | null }; // times = null：加载失败

function TimePanel({
  r,
  notifiesGuest,
  today,
  timeZone,
  conflict,
  slotsFor,
  onPick,
  onCancel,
}: {
  r: ReservationView;
  notifiesGuest: boolean;
  today: string;
  timeZone: string;
  conflict?: { alternatives: number[] };
  slotsFor: ReservationActions["slotsFor"];
  onPick: (startAt: number) => void;
  onCancel: () => void;
}) {
  const t = useTranslations("Reservations");
  const format = useFormatter();
  const [date, setDate] = useState(() => dayOf(r.startAt, timeZone));
  const [slots, setSlots] = useState<Slots | null>(null);
  const [attempt, setAttempt] = useState(0);
  // 选中的时间只对当次冲突提示有效：冲突后重新出现的面板里，上次选的（已被订走的）时间不再算选中。
  const [pick, setPick] = useState<{ ms: number; at: typeof conflict } | null>(null);
  const selected = pick && pick.at === conflict ? pick.ms : null;
  const time = (ms: number) => format.dateTime(new Date(ms), "time", { timeZone });

  // 换日期或点重试时重新取可改到的时间；只认最后一次请求的结果。
  useEffect(() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return;
    let stale = false;
    slotsFor(r.id, date).then(
      (times) => !stale && setSlots({ date, times }),
      () => !stale && setSlots({ date, times: null }),
    );
    return () => {
      stale = true;
    };
  }, [date, attempt, r.id, slotsFor, conflict]); // 冲突后重取：刚被订走的时间要从格子里消失

  const ready = slots?.date === date ? slots : null;
  const loading = ready === null;
  const times = ready?.times ?? null;
  const choices = [...new Set([...(conflict?.alternatives ?? []), ...(times ?? [])])].sort((a, b) => a - b);
  // 时间格由服务端按自然日给；冲突后的「附近时间」来自营业日，可能跨到别的自然日，只留当天的。
  const sameDay = (ms: number) => dayOf(ms, timeZone) === date;
  const visible = times === null ? [] : choices.filter(sameDay);

  return (
    <>
      <SheetHeader className="pr-14">
        <SheetTitle>{t("timeTitle", { name: r.guestName })}</SheetTitle>
        <SheetDescription>{t(notifiesGuest ? "timeBody" : "timeBodyManual")}</SheetDescription>
      </SheetHeader>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-4">
        {!notifiesGuest && <NotNotified phone={r.phone} />}
        {conflict && (
          <div role="alert" className="rounded-lg border border-status-reserved/40 bg-status-reserved-soft p-3 text-sm text-status-reserved-foreground">
            {conflict.alternatives.length > 0 ? t("timeTaken") : t("timeTakenNone")}
          </div>
        )}
        <DatePicker
          today={today}
          maxDaysAhead={365}
          value={date}
          onChange={(d) => {
            setDate(d);
            setPick(null);
          }}
        />

        <div aria-live="polite" aria-busy={loading}>
          {loading ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 aria-hidden className="size-4 animate-spin" />
              {t("slotsLoading")}
            </p>
          ) : times === null ? (
            <div className="space-y-2 rounded-lg border border-dashed p-4 text-sm">
              <p className="text-muted-foreground">{t("slotsFailed")}</p>
              <Button type="button" variant="outline" className="h-10" onClick={() => setAttempt((n) => n + 1)}>
                {t("retry")}
              </Button>
            </div>
          ) : visible.length === 0 ? (
            <p className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">{t("slotsNone")}</p>
          ) : (
            <div role="group" aria-label={t("slotsLabel")} className="grid grid-cols-3 gap-2">
              {visible.map((ms) => (
                <button
                  key={ms}
                  type="button"
                  aria-pressed={selected === ms}
                  onClick={() => setPick({ ms, at: conflict })}
                  className={cn(
                    "h-11 w-full rounded-lg border text-sm font-medium tabular-nums outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50",
                    selected === ms ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:bg-muted",
                    ms === r.startAt && "text-muted-foreground",
                  )}
                >
                  {time(ms)}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
      <SheetFooter>
        <Button type="button" className="h-11" disabled={selected === null || selected === r.startAt} onClick={() => selected !== null && onPick(selected)}>
          {selected === null ? t("timePick") : t("timeConfirm", { time: time(selected) })}
        </Button>
        <Button type="button" variant="ghost" className="h-11" onClick={onCancel}>
          {t("back")}
        </Button>
      </SheetFooter>
    </>
  );
}

type Options = { id: number; list: TableOption[] | null }; // list = null：加载失败

function TablePanel({ r, tablesFor, onPick }: { r: ReservationView; tablesFor: ReservationActions["tablesFor"]; onPick: (o: TableOption) => void }) {
  const t = useTranslations("Reservations");
  const locale = useLocale() as Locale;
  const [options, setOptions] = useState<Options | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let stale = false;
    tablesFor(r.id).then(
      (list) => !stale && setOptions({ id: r.id, list }),
      () => !stale && setOptions({ id: r.id, list: null }),
    );
    return () => {
      stale = true;
    };
  }, [r.id, attempt, tablesFor]);

  const ready = options?.id === r.id ? options : null;
  const loading = ready === null;
  const list = ready?.list ?? null;
  return (
    <>
      <SheetHeader className="pr-14">
        <SheetTitle>{t("tableTitle", { name: r.guestName })}</SheetTitle>
        <SheetDescription>{t("tableBody", { count: r.partySize })}</SheetDescription>
      </SheetHeader>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4" aria-live="polite" aria-busy={loading}>
        {loading ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 aria-hidden className="size-4 animate-spin" />
            {t("tablesLoading")}
          </p>
        ) : list === null ? (
          <div className="space-y-2 rounded-lg border border-dashed p-4 text-sm">
            <p className="text-muted-foreground">{t("tablesFailed")}</p>
            <Button type="button" variant="outline" className="h-10" onClick={() => setAttempt((n) => n + 1)}>
              {t("retry")}
            </Button>
          </div>
        ) : list.length === 0 ? (
          <p className="rounded-2xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">{t("tablesNone")}</p>
        ) : (
          <ul className="grid grid-cols-2 gap-2">
            {list.map((o) => (
              <li key={o.id}>
                <button
                  type="button"
                  onClick={() => onPick(o)}
                  className="flex min-h-16 w-full flex-col items-start justify-center gap-0.5 rounded-lg border bg-card px-3 py-2 text-left outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
                >
                  <span className="text-base font-semibold tabular-nums">{o.code}</span>
                  <span className="max-w-full truncate text-xs text-muted-foreground">
                    {t("seats", { count: o.capacityMax })} · {localize(o.areaName, locale)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
