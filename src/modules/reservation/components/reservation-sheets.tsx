"use client";

import { Loader2 } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useEffect, useId, useState } from "react";
import { FormField } from "@/components/form-section";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { localize } from "@/i18n/localized-text";
import type { Locale } from "@/i18n/routing";
import { cn } from "@/lib/utils";
import type { ReservationActions, ReservationDetails, ReservationView, TableOption } from "../manage-types";
import { EditPanel, NewPanel } from "./reservation-forms";

/** 列表上打开的操作面板。conflict：改约时新时间刚被订走，带上附近仍可订的起点。 */
export type SheetState =
  | { kind: "new" }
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
  timeZone,
  actions,
  handlers,
  onDismiss,
}: {
  sheet: SheetState | null;
  rows: ReservationView[];
  /** 列表当前看的日期：代客订座默认选这一天。 */
  date: string;
  today: string;
  timeZone: string;
  actions: Pick<ReservationActions, "slotsFor" | "tablesFor" | "create" | "slotsForNew">;
  handlers: SheetHandlers;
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
            <NewPanel date={date} today={today} timeZone={timeZone} actions={actions} onCreated={handlers.created} onCancel={onDismiss} />
          </div>
        )}
        {view && view.kind !== "new" && r && (
          // key：换了预订或换了操作就重新挂载，草稿不会带到下一次。
          <div key={`${view.kind}-${r.id}`} className="flex min-h-0 flex-1 flex-col">
            {view.kind === "edit" && <EditPanel r={r} onSave={(d) => handlers.update(r, d)} onCancel={onDismiss} />}
            {view.kind === "time" && (
              <TimePanel r={r} today={today} timeZone={timeZone} conflict={view.conflict} slotsFor={actions.slotsFor} onPick={(ms) => handlers.changeTime(r, ms)} onCancel={onDismiss} />
            )}
            {view.kind === "table" && <TablePanel r={r} tablesFor={actions.tablesFor} onPick={(o) => handlers.changeTable(r, o)} />}
            {view.kind === "cancel" && (
              <Confirm title={t("cancelTitle", { name: r.guestName })} body={t("cancelBody")} action={t("cancelAction")} keep={t("keepBooking")} destructive onConfirm={() => handlers.cancel(r)} onCancel={onDismiss} />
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

function Confirm({
  title,
  body,
  action,
  keep,
  destructive,
  onConfirm,
  onCancel,
}: {
  title: string;
  body: string;
  action: string;
  keep: string;
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <>
      <SheetHeader className="pr-12">
        <SheetTitle>{title}</SheetTitle>
        <SheetDescription>{body}</SheetDescription>
      </SheetHeader>
      <div className="flex-1" />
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
  today,
  timeZone,
  conflict,
  slotsFor,
  onPick,
  onCancel,
}: {
  r: ReservationView;
  today: string;
  timeZone: string;
  conflict?: { alternatives: number[] };
  slotsFor: ReservationActions["slotsFor"];
  onPick: (startAt: number) => void;
  onCancel: () => void;
}) {
  const t = useTranslations("Reservations");
  const format = useFormatter();
  const uid = useId();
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
      <SheetHeader className="pr-12">
        <SheetTitle>{t("timeTitle", { name: r.guestName })}</SheetTitle>
        <SheetDescription>{t("timeBody")}</SheetDescription>
      </SheetHeader>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-4">
        {conflict && (
          <div role="alert" className="rounded-lg border border-status-reserved/40 bg-status-reserved-soft p-3 text-sm text-status-reserved-foreground">
            {conflict.alternatives.length > 0 ? t("timeTaken") : t("timeTakenNone")}
          </div>
        )}
        <FormField id={`${uid}-date`} label={t("date")}>
          <Input
            id={`${uid}-date`}
            type="date"
            min={today}
            value={date}
            onChange={(e) => {
              setDate(e.target.value);
              setPick(null);
            }}
            className="h-11 text-base"
          />
        </FormField>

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
            <ul role="listbox" aria-label={t("slotsLabel")} className="grid grid-cols-3 gap-2">
              {visible.map((ms) => (
                <li key={ms}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={selected === ms}
                    onClick={() => setPick({ ms, at: conflict })}
                    className={cn(
                      "h-11 w-full rounded-lg border text-sm font-medium tabular-nums outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50",
                      selected === ms ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:bg-muted",
                      ms === r.startAt && "text-muted-foreground",
                    )}
                  >
                    {time(ms)}
                  </button>
                </li>
              ))}
            </ul>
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
      <SheetHeader className="pr-12">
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
          <p className="rounded-xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">{t("tablesNone")}</p>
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
