"use client";

// 现场候位（D33）：门口等位的散客。不发任何通知，叫号靠人喊。
import { DoorOpen, Phone, StickyNote, UserCheck, UserPlus, Users } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import { EmptyState } from "@/components/empty-state";
import { FormField } from "@/components/form-section";
import { Button, buttonVariants } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { formatDuration } from "@/lib/duration";
import { cn } from "@/lib/utils";
import { normalizePhone } from "../phone";
import { fittingFree, quoteWait, suggestSeats, type WaitEntry, type WaitInput, type Waitlist, type WaitTable } from "../waitlist-types";
import { newIdempotencyKey } from "./booking-dates";
import { readDraft, writeDraft } from "./drafts";

type Panel = { kind: "add" } | { kind: "seat"; id: number } | { kind: "leave"; id: number };

type Values = { name: string; party: string; phone: string; note: string };
/** 重试用的编号跟着草稿走：回信丢了又刷新过，原样再登记也只有一条。 */
type WaitDraft = { values: Values; tryKey: { fingerprint: string; key: string } | null };

export function WaitlistView({
  data,
  now,
  timeZone,
  busy,
  onAdd,
  onSeat,
  onLeave,
  draftScope,
  keepDraft,
}: {
  draftScope: string;
  /** 登录过期提示挂着：关掉面板只是为了去登录，草稿留着。 */
  keepDraft: boolean;
  data: Waitlist;
  now: number;
  timeZone: string;
  busy: number[];
  /** 返回 false = 没登记上（断网等），表单保留。 */
  onAdd: (input: WaitInput) => Promise<boolean>;
  onSeat: (entry: WaitEntry, table: WaitTable) => void;
  onLeave: (entry: WaitEntry) => void;
}) {
  const t = useTranslations("Waitlist");
  const [panel, setPanel] = useState<Panel | null>(null);
  // 关闭动画播放期间内容还要留着。
  const [last, setLast] = useState(panel);
  if (panel && panel !== last) setLast(panel);
  const view = panel ?? last;
  // 回到这一页（登录过期后重新登录、刷新）时打开没登记完的表单。
  useEffect(() => {
    if (readDraft(draftScope, "wait")) queueMicrotask(() => setPanel((p) => p ?? { kind: "add" }));
  }, [draftScope]);
  // 主动返回或关掉 = 不要这份草稿了。
  const dismiss = () => {
    if (panel?.kind === "add" && !keepDraft) writeDraft(draftScope, "wait", null);
    setPanel(null);
  };

  const waiting = data.entries.filter((e) => e.status === "waiting");
  const closed = data.entries.filter((e) => e.status !== "waiting").sort((a, b) => (b.closedAt ?? 0) - (a.closedAt ?? 0));
  const suggested = suggestSeats(waiting, data.tables);
  const entry = view && view.kind !== "add" ? waiting.find((e) => e.id === view.id) : undefined;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-xl text-sm text-muted-foreground">{t("intro")}</p>
        <Button type="button" className="h-11 rounded-xl px-4" onClick={() => setPanel({ kind: "add" })}>
          <UserPlus aria-hidden />
          {t("add")}
        </Button>
      </div>

      {waiting.length === 0 ? (
        <EmptyState icon={Users} title={t("emptyTitle")} description={t("emptyBody")} />
      ) : (
        <ol aria-label={t("waitingLabel")} className="space-y-2">
          {waiting.map((e, i) => (
            <Waiting
              key={e.id}
              e={e}
              position={i + 1}
              now={now}
              suggested={suggested.get(e.id)}
              fitting={fittingFree(data.tables, e.partySize).length}
              quote={quoteWait(e.partySize, waiting.slice(0, i), data.tables)}
              busy={busy.includes(e.id)}
              timeZone={timeZone}
              onSeat={onSeat}
              onChoose={() => setPanel({ kind: "seat", id: e.id })}
              onLeave={() => setPanel({ kind: "leave", id: e.id })}
            />
          ))}
        </ol>
      )}

      {closed.length > 0 && <Closed entries={closed} timeZone={timeZone} />}

      <Sheet open={panel !== null && (panel.kind === "add" || entry !== undefined)} onOpenChange={(open) => !open && dismiss()}>
        <SheetContent side="right" closeLabel={t("closePanel")} className="data-[side=right]:w-full data-[side=right]:sm:max-w-sm">
          {view?.kind === "add" && <AddPanel data={data} draftScope={draftScope} onAdd={onAdd} onDone={dismiss} />}
          {view?.kind === "seat" && entry && (
            <SeatPanel
              e={entry}
              tables={fittingFree(data.tables, entry.partySize)}
              suggested={suggested.get(entry.id)?.id}
              timeZone={timeZone}
              onPick={(table) => {
                setPanel(null);
                onSeat(entry, table);
              }}
            />
          )}
          {view?.kind === "leave" && entry && (
            <>
              <SheetHeader className="pr-14">
                <SheetTitle>{t("leaveTitle", { name: entry.name })}</SheetTitle>
                <SheetDescription>{t("leaveBody")}</SheetDescription>
              </SheetHeader>
              <SheetFooter>
                <Button
                  type="button"
                  variant="destructive"
                  className="h-11"
                  onClick={() => {
                    setPanel(null);
                    onLeave(entry);
                  }}
                >
                  {t("leaveConfirm")}
                </Button>
                <Button type="button" variant="ghost" className="h-11" onClick={() => setPanel(null)}>
                  {t("keep")}
                </Button>
              </SheetFooter>
            </>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

function Waiting({
  e,
  position,
  now,
  suggested,
  fitting,
  quote,
  busy,
  timeZone,
  onSeat,
  onChoose,
  onLeave,
}: {
  e: WaitEntry;
  position: number;
  now: number;
  suggested: WaitTable | undefined;
  fitting: number;
  quote: ReturnType<typeof quoteWait>;
  busy: boolean;
  timeZone: string;
  onSeat: (entry: WaitEntry, table: WaitTable) => void;
  onChoose: () => void;
  onLeave: () => void;
}) {
  const t = useTranslations("Waitlist");
  const duration = useTranslations("Duration");
  const format = useFormatter();
  const waited = Math.max(0, Math.floor((now - e.createdAt) / 60_000));
  // 登记时就有空桌的（告知 0 分钟）不显示，也不算超时。
  const quoted = e.quotedMinutes || null;
  const overQuote = quoted !== null && waited > quoted;
  const estimate = suggested
    ? t(suggested.until === null ? "tableFree" : "tableFreeUntil", {
        code: suggested.code,
        time: suggested.until === null ? "" : format.dateTime(new Date(suggested.until), "time", { timeZone }),
      })
    : quote.kind === "tooBig"
      ? t("tooBig", { count: e.partySize, max: quote.largest })
      : quote.kind === "unknown"
        ? t("noEstimate")
        : quote.minutes === 0
          ? t("nextUp")
          : t("estimate", { duration: formatDuration(duration, quote.minutes) });

  return (
    <li aria-busy={busy || undefined} className={cn("rounded-2xl border bg-card p-3 shadow-xs", suggested && "border-primary/50", busy && "opacity-70")}>
      <div className="flex items-start gap-3">
        <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-semibold tabular-nums">
          {position}
        </span>
        <div className="min-w-0 flex-1 space-y-1">
          <p className="flex flex-wrap items-baseline gap-x-2.5">
            <span className="min-w-0 text-base font-semibold break-words">{e.name}</span>
            <span className="rounded-md bg-muted px-2 py-0.5 text-xs font-medium tabular-nums">{t("party", { count: e.partySize })}</span>
            <span className={cn("text-sm font-medium tabular-nums", overQuote ? "text-destructive" : "text-muted-foreground")}>
              {t("waited", { duration: formatDuration(duration, waited) })}
              {quoted !== null && ` · ${t("quoted", { duration: formatDuration(duration, quoted) })}`}
            </span>
          </p>
          <p className={cn("text-sm", suggested ? "font-medium text-brand" : "text-muted-foreground")}>{estimate}</p>
          {e.note && (
            <p className="flex items-start gap-1.5 text-sm break-words">
              <StickyNote aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 whitespace-pre-wrap">{e.note}</span>
            </p>
          )}
        </div>
      </div>
      <div className="mt-2.5 flex flex-wrap items-center gap-2 border-t pt-2.5">
        {suggested && (
          <Button type="button" className="h-11 px-3.5" disabled={busy} onClick={() => onSeat(e, suggested)}>
            <UserCheck aria-hidden />
            {t("seatAt", { code: suggested.code })}
          </Button>
        )}
        {fitting > (suggested ? 1 : 0) && (
          <Button type="button" variant={suggested ? "outline" : "default"} className="h-11 px-3.5" disabled={busy} onClick={onChoose}>
            <DoorOpen aria-hidden />
            {t("chooseTable")}
          </Button>
        )}
        {e.phone && (
          <a href={`tel:${e.phone}`} aria-label={`${t("callName", { name: e.name })} ${e.phone}`} className={cn(buttonVariants({ variant: "outline" }), "h-11 px-3.5 tabular-nums")}>
            <Phone aria-hidden />
            {e.phone}
          </a>
        )}
        <Button type="button" variant="ghost" className="ml-auto h-11 px-3.5" disabled={busy} onClick={onLeave}>
          {t("leave")}
        </Button>
      </div>
    </li>
  );
}

function Closed({ entries, timeZone }: { entries: WaitEntry[]; timeZone: string }) {
  const t = useTranslations("Waitlist");
  const format = useFormatter();
  return (
    <details className="rounded-2xl border bg-card px-4 text-sm">
      <summary className="flex min-h-11 cursor-pointer items-center font-medium">{t("closedSection", { count: entries.length })}</summary>
      <ul className="divide-y border-t">
        {entries.map((e) => (
          <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-muted-foreground">
            <span>
              <span className="font-medium text-foreground">{e.name}</span> · {t("party", { count: e.partySize })}
            </span>
            <span className="tabular-nums">
              {e.status === "left" ? t("leftStatus") : e.tableCode ? t("seatedAt", { code: e.tableCode }) : t("seated")}
              {e.closedAt !== null && ` · ${format.dateTime(new Date(e.closedAt), "time", { timeZone })}`}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

function AddPanel({ data, draftScope, onAdd, onDone }: { data: Waitlist; draftScope: string; onAdd: (input: WaitInput) => Promise<boolean>; onDone: () => void }) {
  const t = useTranslations("Waitlist");
  const duration = useTranslations("Duration");
  const uid = useId();
  const [draft] = useState(() => readDraft<WaitDraft>(draftScope, "wait"));
  const [values, setValues] = useState<Values>(draft?.values ?? { name: "", party: "2", phone: "", note: "" });
  const [errors, setErrors] = useState<{ name?: boolean; party?: boolean; phone?: boolean }>({});
  const [submitting, setSubmitting] = useState(false);
  const tryKey = useRef(draft?.tryKey ?? null); // 同一份内容重试只登记一次，改了内容换新键
  useEffect(() => {
    const typed = Boolean(values.name || values.phone || values.note);
    writeDraft(draftScope, "wait", typed ? ({ values, tryKey: tryKey.current } satisfies WaitDraft) : null);
  }, [draftScope, values]);
  const set = (patch: Partial<typeof values>) => setValues((v) => ({ ...v, ...patch }));

  const party = /^\d{1,3}$/.test(values.party.trim()) ? Number(values.party) : NaN;
  const partyOk = party >= 1 && party <= 100;
  const quote = partyOk ? quoteWait(party, data.entries.filter((e) => e.status === "waiting"), data.tables) : null;

  const submit = async () => {
    const next = { name: !values.name.trim(), party: !partyOk, phone: values.phone.trim() !== "" && normalizePhone(values.phone) === null };
    setErrors(next);
    if (next.name || next.party || next.phone || submitting) return;
    setSubmitting(true);
    const input = { name: values.name.trim(), partySize: party, phone: values.phone.trim(), note: values.note.trim() };
    const fingerprint = JSON.stringify(input);
    if (tryKey.current?.fingerprint !== fingerprint) tryKey.current = { fingerprint, key: newIdempotencyKey() };
    writeDraft(draftScope, "wait", { values, tryKey: tryKey.current } satisfies WaitDraft); // 发请求前存编号：这次可能收不到回信
    const ok = await onAdd({ ...input, key: tryKey.current.key });
    setSubmitting(false);
    if (ok) {
      writeDraft(draftScope, "wait", null);
      onDone();
    }
  };

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      className="flex min-h-0 flex-1 flex-col"
    >
      <SheetHeader className="pr-14">
        <SheetTitle>{t("addTitle")}</SheetTitle>
        <SheetDescription>{t("addBody")}</SheetDescription>
      </SheetHeader>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-4">
        <FormField id={`${uid}-name`} label={t("name")} error={errors.name && t("nameError")}>
          <Input id={`${uid}-name`} autoComplete="off" maxLength={80} value={values.name} onChange={(e) => set({ name: e.target.value })} aria-invalid={errors.name || undefined} className="h-11 text-base" />
        </FormField>
        <FormField id={`${uid}-party`} label={t("guests")} error={errors.party && t("partyError")}>
          <Input id={`${uid}-party`} inputMode="numeric" autoComplete="off" value={values.party} onChange={(e) => set({ party: e.target.value })} aria-invalid={errors.party || undefined} className="h-11 text-base tabular-nums" />
        </FormField>
        {quote && (
          <p role="status" className="rounded-lg border bg-muted/60 p-3 text-sm font-medium">
            {quote.kind === "tooBig"
              ? t("tooBig", { count: party, max: quote.largest })
              : quote.kind === "unknown"
                ? t("noEstimate")
                : quote.minutes === 0
                  ? t("readyNow")
                  : t("estimate", { duration: formatDuration(duration, quote.minutes) })}
          </p>
        )}
        <FormField
          id={`${uid}-phone`}
          label={
            <>
              {t("phone")} <span className="font-normal text-muted-foreground">{t("optional")}</span>
            </>
          }
          hint={t("phoneHint")}
          error={errors.phone && t("phoneError")}
        >
          <Input id={`${uid}-phone`} type="tel" inputMode="tel" autoComplete="off" maxLength={40} value={values.phone} onChange={(e) => set({ phone: e.target.value })} aria-invalid={errors.phone || undefined} className="h-11 text-base tabular-nums" />
        </FormField>
        <FormField
          id={`${uid}-note`}
          label={
            <>
              {t("note")} <span className="font-normal text-muted-foreground">{t("optional")}</span>
            </>
          }
        >
          <Textarea id={`${uid}-note`} rows={2} maxLength={200} value={values.note} onChange={(e) => set({ note: e.target.value })} className="px-3 py-2.5" />
        </FormField>
      </div>
      <SheetFooter>
        <Button type="submit" className="h-11" disabled={submitting}>
          {submitting ? t("adding") : t("submit")}
        </Button>
        <Button type="button" variant="ghost" className="h-11" onClick={onDone}>
          {t("back")}
        </Button>
      </SheetFooter>
    </form>
  );
}

function SeatPanel({ e, tables, suggested, timeZone, onPick }: { e: WaitEntry; tables: WaitTable[]; suggested: number | undefined; timeZone: string; onPick: (table: WaitTable) => void }) {
  const t = useTranslations("Waitlist");
  const format = useFormatter();
  return (
    <>
      <SheetHeader className="pr-14">
        <SheetTitle>{t("seatTitle", { name: e.name })}</SheetTitle>
        <SheetDescription>{t("seatBody", { count: e.partySize })}</SheetDescription>
      </SheetHeader>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        {tables.length === 0 ? (
          <p className="rounded-2xl border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">{t("seatNone")}</p>
        ) : (
          <ul className="grid grid-cols-2 gap-2">
            {tables.map((table) => (
              <li key={table.id}>
                <button
                  type="button"
                  onClick={() => onPick(table)}
                  className={cn(
                    "flex min-h-16 w-full flex-col items-start justify-center gap-0.5 rounded-lg border bg-card px-3 py-2 text-left outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50",
                    table.id === suggested && "border-primary bg-brand-soft",
                  )}
                >
                  <span className="text-base font-semibold tabular-nums">{table.code}</span>
                  <span className="text-xs text-muted-foreground">
                    {t("seats", { count: table.capacityMax })}
                    {table.until !== null && ` · ${t("until", { time: format.dateTime(new Date(table.until), "time", { timeZone }) })}`}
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
