"use client";

import { Loader2 } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { FormField } from "@/components/form-section";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SheetDescription, SheetFooter, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { routing } from "@/i18n/routing";
import { zonedParts } from "@/lib/time";
import { cn } from "@/lib/utils";
import type { ReservationActions, ReservationDetails, ReservationEdit, ReservationView } from "../manage-types";
import { normalizePhone } from "../phone";
import { newIdempotencyKey } from "./booking-dates";
import { clearEditDraft, readDraft, writeDraft } from "./drafts";
import { fingerprintHash, readPending, writePending } from "./pending-booking";
import { DatePicker } from "./slot-picker";

/** 备注最长多少字（和服务端 NOTE_MAX 一致；客户端文件不能导入服务端模块）。 */
const NOTE_MAX = 200;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const selectClass =
  "h-11 w-full rounded-lg border border-input bg-background px-3 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50";

type Errors = Partial<Record<"name" | "phone" | "note" | "party", boolean>>;

/** 员工填的信息的校验（和服务端的 zod 同一口径）：返回哪些字段不合格，以及整理好的值。 */
function check(d: { guestName: string; phone: string; partySize: string; note: string }) {
  const guestName = d.guestName.trim();
  const note = d.note.trim();
  const party = /^\d{1,3}$/.test(d.partySize.trim()) ? Number(d.partySize) : NaN;
  const errors: Errors = {
    name: guestName.length === 0 || guestName.length > 80,
    phone: normalizePhone(d.phone) === null,
    note: note.length > NOTE_MAX,
    party: !(party >= 1 && party <= 100),
  };
  return { errors, bad: Object.values(errors).some(Boolean), details: { guestName, phone: d.phone.trim(), partySize: party, note } };
}

/** 姓名、电话、人数、备注四个字段，新建和修改共用。 */
function DetailFields({
  uid,
  values,
  errors,
  onChange,
  hideParty,
}: {
  uid: string;
  values: { guestName: string; phone: string; partySize: string; note: string };
  errors: Errors;
  onChange: (patch: Partial<typeof values>) => void;
  /** 新建订座里人数在时间格上面，不重复出现。 */
  hideParty?: boolean;
}) {
  const t = useTranslations("Reservations");
  return (
    <>
      {!hideParty && (
        <FormField id={`${uid}-party`} label={t("form.guests")} error={errors.party && t("form.partyError")}>
          <Input
            id={`${uid}-party`}
            inputMode="numeric"
            autoComplete="off"
            value={values.partySize}
            onChange={(e) => onChange({ partySize: e.target.value })}
            aria-invalid={errors.party || undefined}
            className="h-11 text-base tabular-nums"
          />
        </FormField>
      )}
      <FormField id={`${uid}-name`} label={t("form.name")} error={errors.name && t("form.nameError")}>
        <Input
          id={`${uid}-name`}
          autoComplete="off"
          maxLength={80}
          value={values.guestName}
          onChange={(e) => onChange({ guestName: e.target.value })}
          aria-invalid={errors.name || undefined}
          className="h-11 text-base"
        />
      </FormField>
      <FormField id={`${uid}-phone`} label={t("form.phone")} hint={t("form.phoneHint")} error={errors.phone && t("form.phoneError")}>
        <Input
          id={`${uid}-phone`}
          type="tel"
          inputMode="tel"
          autoComplete="off"
          maxLength={40}
          value={values.phone}
          onChange={(e) => onChange({ phone: e.target.value })}
          aria-invalid={errors.phone || undefined}
          className="h-11 text-base tabular-nums"
        />
      </FormField>
      <FormField
        id={`${uid}-note`}
        label={
          <>
            {t("form.note")} <span className="font-normal text-muted-foreground">{t("form.optional")}</span>
          </>
        }
        hint={`${values.note.length}/${NOTE_MAX} · ${t("form.noteHint")}`}
        error={errors.note && t("form.noteError", { max: NOTE_MAX })}
      >
        <Textarea
          id={`${uid}-note`}
          rows={3}
          maxLength={NOTE_MAX}
          value={values.note}
          onChange={(e) => onChange({ note: e.target.value })}
          aria-invalid={errors.note || undefined}
          className="px-3 py-2.5"
        />
      </FormField>
    </>
  );
}

/** 系统发不出通知时的提醒：点号码直接拨。 */
export function NotNotified({ phone }: { phone: string }) {
  const t = useTranslations("Reservations");
  return (
    <p className="rounded-lg border border-status-dining/50 bg-status-dining-soft p-3 text-sm text-status-dining-foreground">
      {t.rich("notNotified", {
        phone,
        call: (chunks) => (
          <a href={`tel:${phone}`} className="inline-flex min-h-11 items-center font-semibold whitespace-nowrap underline underline-offset-4">
            {chunks}
          </a>
        ),
      })}
    </p>
  );
}

/** 修改预订信息（人数 / 姓名 / 电话 / 备注）。人数变大而现在的桌坐不下时，服务端会在同一时段里重新挑桌。 */
type Values = { guestName: string; phone: string; partySize: string; note: string };
type EditDraft = { id: number; opened: ReservationDetails; values: Values };

const asValues = (d: ReservationDetails): Values => ({ ...d, partySize: String(d.partySize) });

export function EditPanel({ r, draftScope, onSave, onCancel }: { r: ReservationView; draftScope: string; onSave: (d: ReservationEdit) => void; onCancel: () => void }) {
  const t = useTranslations("Reservations");
  const uid = useId();
  // 打开面板时看到的值：轮询刷新 r 时它不变，服务端靠它分清哪些字段是这里改的。
  const [opened] = useState<ReservationDetails>(() => ({ guestName: r.guestName, phone: r.phone, partySize: r.partySize, note: r.note ?? "" }));
  // 有草稿就接着改：草稿里改过的格子保留，没动过的用现在的值。
  const [values, setValues] = useState<Values>(() => {
    const now = asValues(opened);
    const draft = readDraft<EditDraft>(draftScope, "edit");
    if (draft?.id !== r.id) return now;
    const before = asValues(draft.opened);
    const keep = (k: keyof Values) => (draft.values[k] === before[k] ? now[k] : draft.values[k]);
    return { guestName: keep("guestName"), phone: keep("phone"), partySize: keep("partySize"), note: keep("note") };
  });
  const [errors, setErrors] = useState<Errors>({});
  useEffect(() => {
    const now = asValues(opened);
    const dirty = (Object.keys(now) as (keyof Values)[]).some((k) => values[k] !== now[k]);
    if (dirty) writeDraft(draftScope, "edit", { id: r.id, opened, values } satisfies EditDraft);
    else clearEditDraft(draftScope, r.id);
  }, [draftScope, r.id, opened, values]);
  const submit = () => {
    const c = check(values);
    setErrors(c.errors);
    if (!c.bad) onSave({ ...c.details, opened });
  };
  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      className="flex min-h-0 flex-1 flex-col"
    >
      <SheetHeader className="pr-14">
        <SheetTitle>{t("edit.title", { name: r.guestName })}</SheetTitle>
        <SheetDescription>{t("edit.body")}</SheetDescription>
      </SheetHeader>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-4">
        <DetailFields uid={uid} values={values} errors={errors} onChange={(p) => setValues((v) => ({ ...v, ...p }))} />
      </div>
      <SheetFooter>
        <Button type="submit" className="h-11">
          {t("edit.submit")}
        </Button>
        <Button type="button" variant="ghost" className="h-11" onClick={onCancel}>
          {t("back")}
        </Button>
      </SheetFooter>
    </form>
  );
}

type Slots = { key: string; times: number[] | null }; // times = null：加载失败

/** 从时间轴或「有没有位」带进来的内容。table：点的是哪张桌的空档。 */
export type Prefill = { startAt?: number; partySize?: number; table?: { id: number; code: string; capacityMax: number } };

type NewDraft = { prefill?: Prefill; date: string; values: Values; locale: string; pick: number | null; keepTable: boolean };

/**
 * 员工代客订座（电话订座，D12）：日期 → 人数 → 时间 → 客人信息。时间格是员工口径（不受最短提前量 / 最远天数 / 在线人数限制）。
 * 提交后由服务端和线上订座走同一套选桌和防撞单；时间刚被占 / 不可订时留在面板里重新取时间格，已填内容不丢。
 * 防连点：同一份内容复用同一个幂等键，内容变了才换新键。上一次结果不明时连旧键一起带上，服务端查到订上过就不再订。
 */
export function NewPanel({
  prefill: opening,
  draftScope,
  date: listDate,
  today,
  timeZone,
  actions,
  notifiesGuest,
  onCreated,
  onCancel,
}: {
  prefill?: Prefill;
  draftScope: string;
  /** 列表当前看的营业日：server action 按它返回最新列表。 */
  date: string;
  today: string;
  timeZone: string;
  actions: Pick<ReservationActions, "create" | "slotsForNew">;
  notifiesGuest: boolean;
  onCreated: (rows: ReservationView[]) => void;
  onCancel: () => void;
}) {
  const t = useTranslations("Reservations");
  const uiLocale = useLocale();
  const format = useFormatter();
  const uid = useId();
  // 从时间轴空档等带内容进来的是一条新的订座，不套旧草稿。
  const [draft] = useState(() => (opening ? null : readDraft<NewDraft>(draftScope, "new")));
  const prefill = opening ?? draft?.prefill;
  const [date, setDate] = useState(() => {
    if (draft) return draft.date < today ? today : draft.date;
    return prefill?.startAt ? zonedParts(new Date(prefill.startAt), timeZone).date : listDate < today ? today : listDate;
  });
  const [values, setValues] = useState(draft?.values ?? { guestName: "", phone: "", partySize: String(prefill?.partySize ?? 2), note: "" });
  const [locale, setLocale] = useState<string>(draft?.locale ?? ((routing.locales as readonly string[]).includes(uiLocale) ? uiLocale : routing.defaultLocale));
  const [errors, setErrors] = useState<Errors>({});
  const [pick, setPick] = useState<number | null>(draft ? draft.pick : (prefill?.startAt ?? null));
  const [keepTable, setKeepTable] = useState(draft?.keepTable ?? true);
  // 打过字才算「填了内容」；还没打过字时不动别处留下的草稿。要放在取时间格之前：那个请求在登录过期时会直接把页面带走。
  const hasDraft = useRef(false);
  useEffect(() => {
    const typed = Boolean(values.guestName || values.phone || values.note);
    if (typed || hasDraft.current) writeDraft(draftScope, "new", typed ? ({ prefill, date, values, locale, pick, keepTable } satisfies NewDraft) : null);
    hasDraft.current = typed;
  }, [draftScope, prefill, date, values, locale, pick, keepTable]);
  const [slots, setSlots] = useState<Slots | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<"taken" | "unavailable" | null>(null);

  const party = /^\d{1,3}$/.test(values.partySize.trim()) ? Number(values.partySize) : NaN;
  const partyOk = party >= 1 && party <= 100;
  const slotKey = `${date}|${partyOk ? party : "x"}|${attempt}`;
  const time = (ms: number) => format.dateTime(new Date(ms), "time", { timeZone });

  // 换日期 / 人数、点重试、时间被占后重取时间格；只认最后一次请求的结果。
  useEffect(() => {
    if (!ISO_DATE.test(date) || !partyOk) return;
    let stale = false;
    actions.slotsForNew(date, party).then(
      (times) => !stale && setSlots({ key: slotKey, times }),
      () => !stale && setSlots({ key: slotKey, times: null }),
    );
    return () => {
      stale = true;
    };
  }, [date, party, partyOk, attempt, slotKey, actions]);

  const ready = slots?.key === slotKey ? slots : null;
  const loading = partyOk && ISO_DATE.test(date) && ready === null;
  const times = ready?.times ?? null;
  const selected = pick !== null && times?.includes(pick) ? pick : null;
  // 指定的桌只在坐得下时带给服务端；人数改大了就按平常的规则另挑。
  const table = keepTable ? prefill?.table : undefined;
  const tableFits = table !== undefined && partyOk && party <= table.capacityMax;

  const submit = async () => {
    const c = check(values);
    setErrors(c.errors);
    if (c.bad || selected === null || submitting) return;
    const tableId = tableFits ? table.id : undefined;
    const fingerprint = [selected, c.details.partySize, c.details.guestName, normalizePhone(values.phone), c.details.note, locale, tableId].join("|");
    // 结果不明的提交记在 sessionStorage：关掉面板再开、刷新页面后仍认得出。
    const slot = `staff:${window.location.pathname}`;
    const hash = fingerprintHash(fingerprint);
    const last = readPending(slot);
    const pending = last?.hash === hash ? last : { hash, key: newIdempotencyKey(), older: last ? [...(last.older ?? []), last.key].slice(-20) : [] };
    writePending(slot, pending);
    setSubmitting(true);
    setNotice(null);
    const r = await actions.create(listDate, { ...c.details, startAt: selected, locale, key: pending.key, previousKeys: pending.older, tableId }).catch(() => null);
    setSubmitting(false);
    if (!r) return void toast.error(t("errors.failed")); // 断网：记录保留，再点一次不会订两份
    // 「填得不对」时记录留着：这次什么都没订，更早那几次还没核对过。
    if (r.ok || r.reason !== "invalid") writePending(slot, null);
    if (r.ok || r.reason === "already_booked") writeDraft(draftScope, "new", null);
    if (r.ok) {
      toast.success(t("new.created", { name: c.details.guestName, time: time(selected) }));
      return onCreated(r.rows);
    }
    if (r.reason === "already_booked" || r.reason === "earlier_cancelled") {
      const at = `${format.dateTime(new Date(r.startAt), "date", { timeZone })} ${time(r.startAt)}`;
      const booked = r.reason === "already_booked";
      toast.warning(t(booked ? "new.alreadyBooked" : "new.earlierCancelled", { name: r.guestName, time: at }), { duration: 15_000 });
      // 那条已经不作数：面板留着，记录清掉了，再按一次就是新订。
      return booked ? onCreated(r.rows) : undefined;
    }
    if (r.reason === "invalid")
      return setErrors({ name: r.field === "name", phone: r.field === "phone", note: r.field === "note", party: r.field === "party" });
    setNotice(r.reason === "slot_taken" ? "taken" : "unavailable");
    setPick(null);
    setKeepTable(false); // 那张桌订不到了：之后按平常的规则挑
    setAttempt((n) => n + 1);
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
        <SheetTitle>{t("new.title")}</SheetTitle>
        <SheetDescription>{t("new.body")}</SheetDescription>
      </SheetHeader>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-4">
        {table && (
          <div className="flex items-center justify-between gap-2 rounded-lg border bg-muted/60 py-1 pr-1 pl-3 text-sm">
            <span>{tableFits || !partyOk ? t("new.atTable", { code: table.code }) : t("new.tableTooSmall", { code: table.code, count: table.capacityMax })}</span>
            <Button type="button" variant="ghost" className="h-11 shrink-0" onClick={() => setKeepTable(false)}>
              {t("new.anyTable")}
            </Button>
          </div>
        )}
        <div className="space-y-1.5">
          <p className="text-sm font-medium">{t("date")}</p>
          <DatePicker
            today={today}
            maxDaysAhead={365}
            value={date}
            onChange={(d) => {
              setDate(d);
              setPick(null);
              setNotice(null);
            }}
          />
        </div>

        <FormField id={`${uid}-party`} label={t("form.guests")} error={errors.party && t("form.partyError")}>
          <Input
            id={`${uid}-party`}
            inputMode="numeric"
            autoComplete="off"
            value={values.partySize}
            onChange={(e) => {
              setValues((v) => ({ ...v, partySize: e.target.value }));
              setPick(null);
              setNotice(null);
            }}
            aria-invalid={errors.party || undefined}
            className="h-11 text-base tabular-nums"
          />
        </FormField>

        <div className="space-y-1.5" aria-live="polite" aria-busy={loading}>
          <p className="text-sm font-medium">{t("new.time")}</p>
          {notice && (
            <div role="alert" className="rounded-lg border border-status-reserved/40 bg-status-reserved-soft p-3 text-sm text-status-reserved-foreground">
              {t(notice === "taken" ? "new.taken" : "new.unavailable")}
            </div>
          )}
          {!partyOk || !ISO_DATE.test(date) ? (
            <p className="rounded-lg border border-dashed px-4 py-4 text-center text-sm text-muted-foreground">{t("new.needPartyDate")}</p>
          ) : loading ? (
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
          ) : times.length === 0 ? (
            <p className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">{t("slotsNone")}</p>
          ) : (
            <div role="group" aria-label={t("slotsLabel")} className="grid grid-cols-3 gap-2">
              {times.map((ms) => (
                <button
                  key={ms}
                  type="button"
                  aria-pressed={selected === ms}
                  onClick={() => setPick(ms)}
                  className={cn(
                    "h-11 w-full rounded-lg border text-sm font-medium tabular-nums outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50",
                    selected === ms ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:bg-muted",
                  )}
                >
                  {time(ms)}
                </button>
              ))}
            </div>
          )}
        </div>

        <DetailFields uid={uid} values={values} errors={errors} onChange={(p) => setValues((v) => ({ ...v, ...p }))} hideParty />

        <FormField id={`${uid}-locale`} label={t("new.language")} hint={t(notifiesGuest ? "new.languageHint" : "new.languageHintManual")}>
          <select id={`${uid}-locale`} value={locale} onChange={(e) => setLocale(e.target.value)} className={selectClass}>
            {routing.locales.map((l) => (
              <option key={l} value={l}>
                {t(`new.languages.${l}`)}
              </option>
            ))}
          </select>
        </FormField>
      </div>
      <SheetFooter>
        <Button type="submit" className="h-11" disabled={submitting || selected === null}>
          {submitting ? t("new.submitting") : selected === null ? t("new.pickTime") : t("new.submit", { time: time(selected) })}
        </Button>
        <Button type="button" variant="ghost" className="h-11" onClick={onCancel}>
          {t("back")}
        </Button>
      </SheetFooter>
    </form>
  );
}
