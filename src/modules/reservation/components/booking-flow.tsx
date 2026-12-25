"use client";

import { ArrowLeft, ArrowRight, Clock, MapPin, Users } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useBackClose } from "@/components/use-back-close";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Link, useRouter } from "@/i18n/navigation";
import { postJson } from "@/lib/post-json";
import { zonedParts } from "@/lib/time";
import { cn } from "@/lib/utils";
import { normalizePhone } from "../phone";
import { newIdempotencyKey } from "./booking-dates";
import type { BookingBranch, BookingLimits, BookingResult, BookingSubmit, SlotsResponse } from "./booking-types";
import { rememberBooking } from "./my-bookings";
import { fingerprintHash, lookupBooking, readPending, writePending } from "./pending-booking";
import { callArgs, chip, chipIdle, chipOn, DatePicker, Notice, SlotPanel, useDayText, useSlots } from "./slot-picker";

/** 备注最长多少字（和服务端 NOTE_MAX 一致；这个文件在客户端，不能导入服务端模块）。 */
const NOTE_MAX = 200;
/** 人数直接给几个按钮，再多的放进下拉。 */
const PARTY_CHIPS = 6;
/** 提交最多等这么久，之后中断请求、按钮恢复可点。 */
const SUBMIT_TIMEOUT_MS = 10_000;

type Alert = { kind: "taken"; alternatives: string[] } | { kind: "unavailable" | "phone_limit" | "failed" | "network" | "rate_limited" };

const clock = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/**
 * 食客订座（免注册，两步）：
 * 第 1 步同一屏选人数、日期、时间，点时间即进第 2 步；第 2 步填姓名和手机号。
 * 换人数 / 日期时，原来选的时间还订得到就保留。
 */
export function BookingFlow({
  branch,
  limits,
  today,
  canChangeBranch,
  notifiesGuest,
}: {
  branch: BookingBranch;
  limits: BookingLimits;
  /** 门店本地的今天（"YYYY-MM-DD"）。 */
  today: string;
  canChangeBranch: boolean;
  /** 订座确认现在能不能真的发出去（D29）：决定手机号下面怎么说。 */
  notifiesGuest: boolean;
}) {
  const t = useTranslations("Booking");
  const locale = useLocale();
  const format = useFormatter();
  const dayText = useDayText();
  const router = useRouter();

  const [party, setParty] = useState(() => Math.min(Math.max(2, limits.minParty), limits.maxParty));
  const [date, setDate] = useState(today);
  /** 上次点过的时段：换日期 / 人数后按「几点几分」找回同一个时间。 */
  const [wanted, setWanted] = useState<string | null>(null);
  /** 第 2 步正在订的时段（ISO）；null = 在第 1 步。 */
  const [booking, setBooking] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [note, setNote] = useState("");
  const [noteOpen, setNoteOpen] = useState(false);
  const [errors, setErrors] = useState<{ name?: boolean; phone?: boolean; note?: boolean }>({});
  const [alert, setAlert] = useState<Alert | null>(null);
  const [retryAt, setRetryAt] = useState(0);
  const [now, setNow] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const phoneRef = useRef<HTMLInputElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const leaving = useRef(false);

  const slots = useSlots(`${date}|${party}`, (signal) =>
    fetch(`/api/book/${encodeURIComponent(branch.slug)}/slots?date=${date}&party=${party}`, { signal }).then((r) =>
      r.ok ? (r.json() as Promise<SlotsResponse>) : Promise.reject(new Error(String(r.status))),
    ),
  );
  const minutesOf = (iso: string) => zonedParts(new Date(iso), branch.timeZone).minutes;
  const timeText = (iso: string) => format.dateTime(new Date(iso), { hour: "numeric", minute: "2-digit", timeZone: branch.timeZone });
  const selected = wanted === null ? null : (slots.data?.slots.find((s) => minutesOf(s) === minutesOf(wanted)) ?? null);
  /** 选过的时间在现在的日期 / 人数下没有了（订满整天时由空状态说明，不重复提示）。 */
  const gone = wanted !== null && !selected && !!slots.data?.slots.length;

  // 进入第 2 步时聚焦姓名框，少点一下。
  useEffect(() => {
    if (booking) nameRef.current?.focus();
  }, [booking]);

  useEffect(() => {
    if (!retryAt) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [retryAt]);
  const waitMs = Math.max(0, retryAt - now);

  // Next 把离开的页面连同状态留在后台：订成功跳走时清掉表单，不然按返回或「再订一次」看到的是上次填的内容和一直灰着的按钮。
  // 在页面藏起来时清（layout effect 的清理），跳转过程中不会闪回第 1 步。
  useLayoutEffect(
    () => () => {
      if (!leaving.current) return;
      leaving.current = false;
      setBooking(null);
      setWanted(null);
      setName("");
      setPhone("");
      setNote("");
      setNoteOpen(false);
      setSubmitting(false);
    },
    [],
  );

  const goToBooking = (code: string) => {
    writePending(branch.slug, null);
    leaving.current = true;
    rememberBooking(code);
    router.replace(`/book/r/${code}`);
  };
  const alreadyBooked = (code: string) => {
    toast.success(t("alreadyBooked"));
    goToBooking(code);
  };

  // 上一次提交结果不明（超时后刷新、离开又回来）：打开页面先问一声订上没有。问不到就算了，提交前还会再问。
  const checkPending = useEffectEvent(() => {
    const pending = readPending(branch.slug);
    if (!pending) return;
    lookupBooking(branch.slug, pending.key).then(
      // 回来得晚、提交那边已经处理过了就不再跳一次。
      (code) => code && readPending(branch.slug)?.key === pending.key && alreadyBooked(code),
      () => {},
    );
  });
  useEffect(() => checkPending(), []);

  const pick = (iso: string) => {
    setWanted(iso);
    setBooking(iso);
    setAlert(null);
  };
  // 第 2 步占一条历史记录：手机上按返回键回到第 1 步，而不是离开页面、丢掉填过的内容。
  useBackClose(booking !== null, () => setBooking(null));
  const changeDate = (d: string) => {
    setDate(d);
    setAlert(null);
  };
  const changeParty = (n: number) => {
    setParty(n);
    setAlert(null);
  };

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!booking || submitting || waitMs > 0) return;
    const guestName = name.trim();
    const e164 = normalizePhone(phone);
    const guestNote = note.trim();
    const bad = { name: guestName.length === 0 || guestName.length > 80, phone: !e164, note: guestNote.length > NOTE_MAX };
    setErrors(bad);
    if (bad.name || bad.phone || bad.note) {
      if (bad.note) setNoteOpen(true);
      (bad.name ? nameRef : bad.phone ? phoneRef : noteRef).current?.focus();
      return;
    }

    const hash = fingerprintHash([booking, party, guestName, e164, guestNote].join("|"));

    setSubmitting(true);
    setAlert(null);
    // 时间没订到：回到第 1 步挑别的，填过的姓名、手机号、备注都还在。
    const backToTimes = (next: Alert) => {
      setBooking(null);
      setWanted(null);
      setAlert(next);
      slots.refresh();
      window.scrollTo({ top: 0 });
    };
    try {
      let pending = readPending(branch.slug);
      if (pending && pending.hash !== hash) {
        // 上一次结果不明、这次内容变了：先确认上一次没订上，免得一个人订出两条。
        const code = await lookupBooking(branch.slug, pending.key);
        if (code) return alreadyBooked(code);
        pending = null;
      }
      pending ??= { hash, key: newIdempotencyKey() };
      writePending(branch.slug, pending);
      const body: BookingSubmit = { slug: branch.slug, startAt: booking, partySize: party, guestName, phone, note: guestNote, locale, idempotencyKey: pending.key };
      const r = await postJson<BookingResult>(`/api/book/${encodeURIComponent(branch.slug)}/reservations`, body, SUBMIT_TIMEOUT_MS);
      if (r.ok) return goToBooking(r.code);
      // 限流时这次什么都没做，同样内容的上一次结果仍然不明，记录留着。
      if (r.reason !== "rate_limited") writePending(branch.slug, null);
      switch (r.reason) {
        case "invalid":
          setErrors({ name: r.field === "name", phone: r.field === "phone", note: r.field === "note" });
          if (r.field === "note") setNoteOpen(true);
          if (!r.field) setAlert({ kind: "failed" });
          break;
        case "slot_taken":
          backToTimes({ kind: "taken", alternatives: r.alternatives });
          break;
        case "slot_unavailable":
          backToTimes({ kind: "unavailable" });
          break;
        case "phone_limit":
          setAlert({ kind: "phone_limit" });
          break;
        case "rate_limited":
          setNow(Date.now());
          setRetryAt(Date.now() + r.retryAfterSeconds * 1000);
          setAlert({ kind: "rate_limited" });
          break;
        case "idempotency_conflict":
          setAlert({ kind: "failed" });
          break;
      }
    } catch {
      setAlert({ kind: "network" });
    } finally {
      if (!leaving.current) setSubmitting(false);
    }
  }

  const summary = (iso: string) => `${dayText(date)} · ${timeText(iso)} · ${t("guestCount", { count: party })}`;
  const showNoteField = noteOpen || note.length > 0 || Boolean(errors.note);
  const chipCount = Math.min(PARTY_CHIPS, limits.maxParty - limits.minParty + 1);
  const chips = Array.from({ length: chipCount }, (_, i) => limits.minParty + i);
  const larger = Array.from({ length: limits.maxParty - limits.minParty + 1 - chipCount }, (_, i) => limits.minParty + chipCount + i);
  const card = "rounded-3xl border bg-card p-4 shadow-sm sm:p-5";
  const heading = "flex items-center gap-1.5 text-sm font-semibold";

  return (
    <div className="space-y-4 pb-10 animate-fade-up motion-reduce:animate-none">
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-semibold tracking-tight text-balance sm:text-3xl">{branch.name}</h1>
          {branch.address && (
            <p className="mt-0.5 flex items-start gap-1.5 text-sm wrap-anywhere text-muted-foreground">
              <MapPin aria-hidden className="mt-0.5 size-3.5 shrink-0 text-brand" />
              {branch.address}
            </p>
          )}
        </div>
        {canChangeBranch && (
          <Link href="/book" className="inline-flex min-h-11 shrink-0 items-center rounded-xl border bg-card px-3 text-sm font-medium text-primary shadow-xs hover:bg-brand-soft">
            {t("changeBranch")}
          </Link>
        )}
      </header>

      {/* grid-cols-1：否则日期条的最小宽度会把手机页面撑宽 */}
      {!booking ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 lg:items-start">
          <div className={cn(card, "space-y-5")}>
            <section className="space-y-2.5">
              <h2 id="guests-label" className={heading}>
                <Users aria-hidden className="size-4 text-brand" />
                {t("guests")}
              </h2>
              <div role="group" aria-labelledby="guests-label" className="flex flex-wrap gap-1.5">
                {chips.map((n) => (
                  <button key={n} type="button" aria-pressed={party === n} aria-label={t("guestCount", { count: n })} onClick={() => changeParty(n)} className={cn(chip, "h-11 min-w-11 px-3", party === n ? chipOn : chipIdle)}>
                    {n}
                  </button>
                ))}
                {larger.length > 0 && (
                  <select
                    aria-label={t("moreGuests")}
                    value={larger.includes(party) ? party : ""}
                    onChange={(e) => e.target.value && changeParty(Number(e.target.value))}
                    className={cn(chip, "h-11 cursor-pointer px-2.5", larger.includes(party) ? chipOn : chipIdle)}
                  >
                    <option value="">{`${larger[0]}+`}</option>
                    {larger.map((n) => (
                      <option key={n} value={n}>
                        {t("guestCount", { count: n })}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              {party >= limits.maxParty && (
                <p className="text-sm text-muted-foreground">
                  {branch.phone ? t.rich("largeParty", { max: limits.maxParty, ...callArgs(branch.phone) }) : t("largePartyNoPhone", { max: limits.maxParty })}
                </p>
              )}
            </section>

            <section className="space-y-2.5">
              <h2 className={heading}>
                <span>{t("date")}</span>
                <span className="font-normal text-muted-foreground">{dayText(date)}</span>
              </h2>
              <DatePicker today={today} maxDaysAhead={limits.maxDaysAhead} value={date} onChange={changeDate} />
            </section>
          </div>

          <section aria-busy={slots.loading} className={cn(card, "space-y-4")}>
            <h2 className={heading}>
              <Clock aria-hidden className="size-4 text-brand" />
              {t("time")}
            </h2>
            {alert?.kind === "taken" && (
              <Notice title={t("alerts.takenTitle")}>
                {alert.alternatives.length > 0 ? (
                  <>
                    <p>{t("alerts.takenBody")}</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {alert.alternatives.map((iso) => (
                        <button key={iso} type="button" onClick={() => pick(iso)} className={cn(chip, chipIdle, "h-11 px-3.5 text-foreground")}>
                          {timeText(iso)}
                        </button>
                      ))}
                    </div>
                  </>
                ) : (
                  <p>{t("alerts.takenNone", { date: dayText(date), guests: t("guestCount", { count: party }) })}</p>
                )}
              </Notice>
            )}
            {alert?.kind === "unavailable" && (
              <Notice title={t("alerts.unavailableTitle")}>
                <p>{t("alerts.unavailableBody")}</p>
              </Notice>
            )}
            {gone && (
              <p role="status" className="rounded-xl bg-muted px-3 py-2 text-sm">
                {t("timeGone", { time: timeText(wanted) })}
              </p>
            )}
            <SlotPanel slots={slots} date={date} guests={party} phone={branch.phone} timeZone={branch.timeZone} selected={selected} onPick={pick} onDate={changeDate} />
            {selected && (
              <Button type="button" size="lg" onClick={() => pick(selected)} className="h-12 w-full rounded-xl text-base font-semibold">
                {t("continueAt", { time: timeText(selected) })}
                <ArrowRight aria-hidden />
              </Button>
            )}
          </section>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[2fr_3fr] lg:items-start">
          <section aria-label={t("yourTable")} className="rounded-3xl border border-primary/20 bg-brand-soft p-4 sm:p-5">
            <h2 className="text-xs font-medium text-brand">{t("yourTable")}</h2>
            <p className="mt-1 text-lg font-semibold tabular-nums">{summary(booking)}</p>
            <Button type="button" variant="outline" onClick={() => setBooking(null)} className="mt-3 h-11 rounded-xl bg-card px-3.5">
              <ArrowLeft aria-hidden />
              {t("back")}
            </Button>
          </section>

          <form id="booking-form" onSubmit={onSubmit} noValidate className={cn(card, "space-y-4")}>
            <h2 className="text-base font-semibold">{t("details")}</h2>
            <div className="space-y-1.5">
              <Label htmlFor="guest-name">{t("name")}</Label>
              <Input
                id="guest-name"
                ref={nameRef}
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoComplete="name"
                maxLength={80}
                placeholder={t("namePlaceholder")}
                aria-invalid={errors.name || undefined}
                aria-describedby={errors.name ? "guest-name-error" : undefined}
                className="h-11 rounded-xl bg-background/60 px-3.5 text-base"
              />
              {errors.name && (
                <p id="guest-name-error" className="text-sm text-destructive">
                  {t("nameError")}
                </p>
              )}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="guest-phone">{t("phone")}</Label>
              <Input
                id="guest-phone"
                ref={phoneRef}
                type="tel"
                inputMode="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                autoComplete="tel"
                maxLength={40}
                placeholder={t("phonePlaceholder")}
                aria-invalid={errors.phone || undefined}
                aria-describedby={errors.phone ? "guest-phone-error" : "guest-phone-hint"}
                className="h-11 rounded-xl bg-background/60 px-3.5 text-base tabular-nums"
              />
              {errors.phone ? (
                <p id="guest-phone-error" className="text-sm text-destructive">
                  {t("phoneError")}
                </p>
              ) : (
                <p id="guest-phone-hint" className="text-xs text-muted-foreground">
                  {t(notifiesGuest ? "phoneHint" : "phoneHintCall")}
                </p>
              )}
            </div>

            {showNoteField ? (
              <div className="space-y-1.5">
                <Label htmlFor="guest-note">
                  {t("note")} <span className="font-normal text-muted-foreground">{t("optional")}</span>
                </Label>
                <Textarea
                  id="guest-note"
                  ref={noteRef}
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  maxLength={NOTE_MAX}
                  rows={2}
                  placeholder={t("notePlaceholder")}
                  aria-invalid={errors.note || undefined}
                  aria-describedby={errors.note ? "guest-note-error" : "guest-note-hint"}
                  className="rounded-xl bg-background/60 px-3.5 text-base"
                />
                {errors.note ? (
                  <p id="guest-note-error" className="text-sm text-destructive">
                    {t("noteError", { max: NOTE_MAX })}
                  </p>
                ) : (
                  <p id="guest-note-hint" className="text-xs text-muted-foreground">
                    {t("noteHint")}
                  </p>
                )}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setNoteOpen(true);
                  requestAnimationFrame(() => noteRef.current?.focus());
                }}
                className="inline-flex min-h-11 items-center rounded-lg text-sm font-medium text-primary outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                + {t("note")} {t("optional")}
              </button>
            )}

            {alert?.kind === "phone_limit" && (
              <Notice title={t("alerts.phoneLimitTitle")}>
                <p>{branch.phone ? t.rich("alerts.phoneLimitCall", callArgs(branch.phone)) : t("alerts.phoneLimitBody")}</p>
              </Notice>
            )}
            {alert?.kind === "rate_limited" && (
              <Notice title={t("alerts.rateLimitedTitle")}>
                <p>{t("alerts.rateLimitedBody", { time: clock(waitMs) })}</p>
              </Notice>
            )}
            {(alert?.kind === "failed" || alert?.kind === "network") && (
              <Notice title={t(`alerts.${alert.kind}Title`)}>
                <p>{t(`alerts.${alert.kind}Body`)}</p>
              </Notice>
            )}

            <p className="text-xs text-muted-foreground">{t("privacy")}</p>
            <Button type="submit" size="lg" disabled={submitting || waitMs > 0} className="h-12 w-full rounded-xl text-base font-semibold">
              {submitting ? t("confirming") : waitMs > 0 ? t("retryIn", { time: clock(waitMs) }) : t("confirm")}
            </Button>
          </form>
        </div>
      )}
    </div>
  );
}
