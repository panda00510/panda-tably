"use client";

// 确认页上的「改时间 / 取消订座」（D28）。只在已确认且未到开始时间时出现；服务端会再判一次。
import { CalendarClock, Check, Loader2, X } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useRouter } from "@/i18n/navigation";
import { postJson } from "@/lib/post-json";
import { zonedParts } from "@/lib/time";
import { cn } from "@/lib/utils";
import type { BookingBranch, GuestActionResult, GuestActions } from "./booking-types";
import { callArgs, chip, chipIdle, DatePicker, Notice, SlotPanel, useSlots } from "./slot-picker";

type Panel = "change" | "cancel" | null;
type Failure = Extract<GuestActionResult, { ok: false }> | { ok: false; reason: "failed" };

export function GuestManage({
  code,
  branch,
  startAt,
  partySize,
  changesLeft,
  today,
  maxDaysAhead,
  notifies,
  actions,
}: {
  code: string;
  branch: BookingBranch;
  startAt: string;
  partySize: number;
  changesLeft: number;
  today: string;
  /** null = 门店暂停接单，只能取消。 */
  maxDaysAhead: number | null;
  notifies: { rescheduled: boolean };
  actions: GuestActions;
}) {
  const t = useTranslations("Booking.manage");
  const format = useFormatter();
  const router = useRouter();
  const [panel, setPanel] = useState<Panel>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [changedTo, setChangedTo] = useState<string | null>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);

  const when = (iso: string) => format.dateTime(new Date(iso), { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: branch.timeZone });
  const open = (next: Panel) => {
    setPanel(next);
    setFailure(null);
    setChangedTo(null);
  };
  useEffect(() => {
    if (!panel) return;
    titleRef.current?.focus();
    titleRef.current?.scrollIntoView({ block: "nearest" });
  }, [panel]);

  const post = (op: "cancel" | "time", body: { startAt?: string }) => postJson<GuestActionResult>(`/api/book/r/${code}/${op}`, body);

  async function run(call: () => Promise<GuestActionResult>, done: () => void) {
    setBusy(true);
    setFailure(null);
    try {
      const r = await call();
      if (r.ok) {
        done();
        router.refresh();
        return r;
      }
      setFailure(r);
      // 状态已经变了（被门店改过、过了开始时间……）：让页面跟上。
      if (r.reason === "not_confirmed" || r.reason === "started" || r.reason === "not_found") router.refresh();
      return r;
    } catch {
      setFailure({ ok: false, reason: "failed" });
    } finally {
      setBusy(false);
    }
  }

  const errorNotice = failure && failure.reason !== "slot_taken" && (
    <Notice title={t("failedTitle")}>
      <p>{branch.phone && failure.reason !== "failed" && failure.reason !== "rate_limited" ? t.rich(`errorsCall.${failure.reason}`, callArgs(branch.phone)) : t(`errors.${failure.reason}`)}</p>
    </Notice>
  );
  const canChange = maxDaysAhead !== null && changesLeft > 0;

  return (
    <div className="space-y-3">
      {changedTo && (
        <p role="status" className="flex items-start gap-2 rounded-2xl border border-primary/30 bg-brand-soft p-4 text-sm">
          <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-brand" />
          <span>
            <span className="block font-semibold">{t("changed", { when: when(changedTo) })}</span>
            <span className="block text-muted-foreground">{t(notifies.rescheduled ? "changedWhatsapp" : "changedSave")}</span>
          </span>
        </p>
      )}

      {panel === null && (
        <>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button type="button" variant="outline" disabled={!canChange} onClick={() => open("change")} className="h-12 rounded-xl sm:flex-1 bg-card text-base">
              <CalendarClock aria-hidden />
              {t("change")}
            </Button>
            <Button type="button" variant="outline" onClick={() => open("cancel")} className="h-12 rounded-xl sm:flex-1 bg-card text-base text-destructive hover:text-destructive">
              <X aria-hidden />
              {t("cancel")}
            </Button>
          </div>
          {!canChange && (
            <p className="text-center text-sm text-muted-foreground">
              {branch.phone ? t.rich("noMoreChangesCall", callArgs(branch.phone)) : t("noMoreChanges")}
            </p>
          )}
          {errorNotice}
        </>
      )}

      {panel === "cancel" && (
        <section aria-labelledby="cancel-title" className="space-y-3 rounded-3xl border border-destructive/30 bg-card p-4">
          <h2 id="cancel-title" ref={titleRef} tabIndex={-1} className="text-base font-semibold outline-none">
            {t("cancelTitle")}
          </h2>
          <p className="text-sm text-muted-foreground">{t("cancelBody")}</p>
          {errorNotice}
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <Button type="button" variant="outline" disabled={busy} onClick={() => open(null)} className="h-12 rounded-xl sm:flex-1">
              {t("keep")}
            </Button>
            <Button type="button" variant="destructive" disabled={busy} onClick={() => void run(() => post("cancel", {}), () => setPanel(null))} className="h-12 rounded-xl sm:flex-1">
              {busy && <Loader2 aria-hidden className="animate-spin motion-reduce:animate-none" />}
              {t(busy ? "cancelling" : "cancelConfirm")}
            </Button>
          </div>
        </section>
      )}

      {panel === "change" && maxDaysAhead !== null && (
        <ChangePanel
          titleRef={titleRef}
          branch={branch}
          startAt={startAt}
          partySize={partySize}
          changesLeft={changesLeft}
          today={today}
          maxDaysAhead={maxDaysAhead}
          busy={busy}
          failure={failure}
          error={errorNotice}
          actions={actions}
          onClose={() => open(null)}
          onConfirm={(iso) =>
            run(
              () => post("time", { startAt: iso }),
              () => {
                setPanel(null);
                setChangedTo(iso);
              },
            )
          }
          when={when}
        />
      )}
    </div>
  );
}

function ChangePanel({
  titleRef,
  branch,
  startAt,
  partySize,
  changesLeft,
  today,
  maxDaysAhead,
  busy,
  failure,
  error,
  actions,
  onClose,
  onConfirm,
  when,
}: {
  titleRef: React.RefObject<HTMLHeadingElement | null>;
  branch: BookingBranch;
  startAt: string;
  partySize: number;
  changesLeft: number;
  today: string;
  maxDaysAhead: number;
  busy: boolean;
  failure: Failure | null;
  error: React.ReactNode;
  actions: GuestActions;
  onClose: () => void;
  onConfirm: (iso: string) => Promise<GuestActionResult | undefined>;
  when: (iso: string) => string;
}) {
  const t = useTranslations("Booking.manage");
  const current = zonedParts(new Date(startAt), branch.timeZone).date;
  const [date, setDate] = useState(current < today ? today : current);
  const [picked, setPicked] = useState<string | null>(null);
  const slots = useSlots(date, async () => {
    const r = await actions.slots(date);
    if (!r) throw new Error("unavailable");
    return r;
  });
  const selected = picked && slots.data?.slots.includes(picked) ? picked : null;
  const changeDate = (d: string) => {
    setDate(d);
    setPicked(null);
  };
  const confirm = async (iso: string) => {
    const r = await onConfirm(iso);
    if (r && !r.ok && (r.reason === "slot_taken" || r.reason === "slot_unavailable")) {
      setPicked(null);
      slots.refresh();
    }
  };

  return (
    <section aria-labelledby="change-title" className="space-y-4 rounded-3xl border bg-card p-4">
      <div>
        <h2 id="change-title" ref={titleRef} tabIndex={-1} className="text-base font-semibold outline-none">
          {t("changeTitle")}
        </h2>
        <p className="text-sm text-muted-foreground">{t("changesLeft", { count: changesLeft })}</p>
      </div>
      <DatePicker today={today} maxDaysAhead={maxDaysAhead} value={date} onChange={changeDate} />
      {failure?.reason === "slot_taken" && (
        <Notice title={t("takenTitle")}>
          <p>{t(failure.alternatives.length > 0 ? "takenBody" : "takenNone")}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {failure.alternatives.map((iso) => (
              <button key={iso} type="button" disabled={busy} onClick={() => void confirm(iso)} className={cn(chip, chipIdle, "h-11 px-3.5 text-foreground")}>
                {when(iso)}
              </button>
            ))}
          </div>
        </Notice>
      )}
      {error}
      <SlotPanel slots={slots} date={date} guests={partySize} phone={branch.phone} timeZone={branch.timeZone} selected={selected} onPick={setPicked} onDate={changeDate} />
      <div className="flex flex-col-reverse gap-2 sm:flex-row">
        <Button type="button" variant="outline" disabled={busy} onClick={onClose} className="h-12 rounded-xl sm:flex-1">
          {t("keepTime")}
        </Button>
        <Button type="button" disabled={busy || !selected} onClick={() => selected && void confirm(selected)} className="h-auto min-h-12 rounded-xl sm:flex-1 py-2 whitespace-normal">
          {busy && <Loader2 aria-hidden className="animate-spin motion-reduce:animate-none" />}
          {busy ? t("changing") : selected ? t("changeTo", { when: when(selected) }) : t("pickFirst")}
        </Button>
      </div>
    </section>
  );
}
