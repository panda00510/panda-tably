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
import { cn } from "@/lib/utils";
import type { ReservationActions, ReservationDetails, ReservationView } from "../manage-types";
import { normalizePhone } from "../phone";
import { newIdempotencyKey } from "./booking-dates";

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

/** 修改预订信息（人数 / 姓名 / 电话 / 备注）。人数变大而现在的桌坐不下时，服务端会在同一时段里重新挑桌。 */
export function EditPanel({ r, onSave, onCancel }: { r: ReservationView; onSave: (d: ReservationDetails) => void; onCancel: () => void }) {
  const t = useTranslations("Reservations");
  const uid = useId();
  const [values, setValues] = useState({ guestName: r.guestName, phone: r.phone, partySize: String(r.partySize), note: r.note ?? "" });
  const [errors, setErrors] = useState<Errors>({});
  const submit = () => {
    const c = check(values);
    setErrors(c.errors);
    if (!c.bad) onSave(c.details);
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
      <SheetHeader className="pr-12">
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

/**
 * 员工代客订座（电话订座，D12）：日期 → 人数 → 时间 → 客人信息。时间格是员工口径（不受最短提前量 / 最远天数 / 在线人数限制）。
 * 提交后由服务端和线上订座走同一套选桌和防撞单；时间刚被占 / 不可订时留在面板里重新取时间格，已填内容不丢。
 * 防连点：同一份内容复用同一个幂等键，内容变了才换新键。
 */
export function NewPanel({
  date: listDate,
  today,
  timeZone,
  actions,
  onCreated,
  onCancel,
}: {
  date: string;
  today: string;
  timeZone: string;
  actions: Pick<ReservationActions, "create" | "slotsForNew">;
  onCreated: (rows: ReservationView[]) => void;
  onCancel: () => void;
}) {
  const t = useTranslations("Reservations");
  const uiLocale = useLocale();
  const format = useFormatter();
  const uid = useId();
  const [date, setDate] = useState(listDate < today ? today : listDate);
  const [values, setValues] = useState({ guestName: "", phone: "", partySize: "2", note: "" });
  const [locale, setLocale] = useState<string>((routing.locales as readonly string[]).includes(uiLocale) ? uiLocale : routing.defaultLocale);
  const [errors, setErrors] = useState<Errors>({});
  const [pick, setPick] = useState<number | null>(null);
  const [slots, setSlots] = useState<Slots | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [notice, setNotice] = useState<"taken" | "unavailable" | null>(null);
  const tryKey = useRef<{ fingerprint: string; key: string } | null>(null);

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

  const submit = async () => {
    const c = check(values);
    setErrors(c.errors);
    if (c.bad || selected === null || submitting) return;
    const fingerprint = [selected, c.details.partySize, c.details.guestName, normalizePhone(values.phone), c.details.note, locale].join("|");
    if (tryKey.current?.fingerprint !== fingerprint) tryKey.current = { fingerprint, key: newIdempotencyKey() };
    setSubmitting(true);
    setNotice(null);
    const r = await actions.create(date, { ...c.details, startAt: selected, locale, key: tryKey.current.key }).catch(() => null);
    setSubmitting(false);
    if (!r) return void toast.error(t("errors.failed")); // 断网：键保留，再点一次不会订两份
    if (r.ok) {
      toast.success(t("new.created", { name: c.details.guestName, time: time(selected) }));
      tryKey.current = null;
      return onCreated(r.rows);
    }
    if (r.reason === "invalid")
      return setErrors({ name: r.field === "name", phone: r.field === "phone", note: r.field === "note", party: r.field === "party" });
    setNotice(r.reason === "slot_taken" ? "taken" : "unavailable");
    setPick(null);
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
      <SheetHeader className="pr-12">
        <SheetTitle>{t("new.title")}</SheetTitle>
        <SheetDescription>{t("new.body")}</SheetDescription>
      </SheetHeader>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 pb-4">
        <FormField id={`${uid}-date`} label={t("date")}>
          <Input
            id={`${uid}-date`}
            type="date"
            min={today}
            value={date}
            onChange={(e) => {
              setDate(e.target.value);
              setPick(null);
              setNotice(null);
            }}
            className="h-11 text-base"
          />
        </FormField>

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
            <ul role="listbox" aria-label={t("slotsLabel")} className="grid grid-cols-3 gap-2">
              {times.map((ms) => (
                <li key={ms}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={selected === ms}
                    onClick={() => setPick(ms)}
                    className={cn(
                      "h-11 w-full rounded-lg border text-sm font-medium tabular-nums outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50",
                      selected === ms ? "border-primary bg-primary text-primary-foreground" : "bg-card hover:bg-muted",
                    )}
                  >
                    {time(ms)}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <DetailFields uid={uid} values={values} errors={errors} onChange={(p) => setValues((v) => ({ ...v, ...p }))} hideParty />

        <FormField id={`${uid}-locale`} label={t("new.language")} hint={t("new.languageHint")}>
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
