"use client";

import { ArrowLeft, ArrowRight, Calendar, CalendarX2, Check, ChevronRight, Clock, MapPin, Minus, Moon, Plus, Sun, TriangleAlert, Users, WifiOff } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { Link, useRouter } from "@/i18n/navigation";
import { addDays, zonedParts } from "@/lib/time";
import { cn } from "@/lib/utils";
import { normalizePhone } from "../phone";
import { calendarDay, isLunch, newIdempotencyKey, stripDates, STRIP_DAYS } from "./booking-dates";
import type { BookingBranch, BookingLimits, BookingResult, BookingSubmit, SlotsResponse } from "./booking-types";

/** 备注最长多少字（和服务端 NOTE_MAX 一致；这个文件在客户端，不能导入服务端模块）。 */
const NOTE_MAX = 200;

type Step = 1 | 2 | 3;
type MealFilter = "all" | "lunch" | "dinner";

type Alert =
  | { kind: "taken"; alternatives: string[] }
  | { kind: "unavailable" | "phone_limit" | "failed" | "network" }
  | { kind: "rate_limited" };

type Loaded = { key: string; data: SlotsResponse | null }; // data = null：加载失败

const useNow = (active: boolean) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [active]);
  return now;
};

const clock = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/**
 * 食客订座（免注册，三步引导式）：
 * Step 1 人数与日期 → Step 2 选择时段（午/晚市分段） → Step 3 联系方式确认。
 * 每一屏只聚焦一个决策，消除视觉压迫感；已完成的步骤可点击回退修改。
 */
export function BookingFlow({
  branch,
  limits,
  today,
  canChangeBranch,
  submit,
}: {
  branch: BookingBranch;
  limits: BookingLimits;
  /** 门店本地的今天（"YYYY-MM-DD"）。 */
  today: string;
  canChangeBranch: boolean;
  submit: (input: BookingSubmit) => Promise<BookingResult>;
}) {
  const t = useTranslations("Booking");
  const locale = useLocale();
  const format = useFormatter();
  const router = useRouter();

  const [step, setStep] = useState<Step>(1);
  const [party, setParty] = useState(() => Math.min(Math.max(2, limits.minParty), limits.maxParty));
  const [date, setDate] = useState(today);
  const [slot, setSlot] = useState<string | null>(null);
  const [mealFilter, setMealFilter] = useState<MealFilter>("all");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [note, setNote] = useState("");
  const [noteOpen, setNoteOpen] = useState(false);
  const [errors, setErrors] = useState<{ name?: boolean; phone?: boolean; note?: boolean }>({});
  const [alert, setAlert] = useState<Alert | null>(null);
  const [retryAt, setRetryAt] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [reloads, setReloads] = useState(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const attempt = useRef<{ fingerprint: string; key: string } | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const phoneRef = useRef<HTMLInputElement>(null);
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const leaving = useRef(false);

  const key = `${date}|${party}|${reloads}`;
  const current = loaded?.key === key ? loaded : null;
  const loading = !current;
  const data = current?.data ?? null;

  // 预加载当前人数与日期的可订时段，切到第 2 步时可瞬间展示。
  useEffect(() => {
    const ctrl = new AbortController();
    fetch(`/api/book/${encodeURIComponent(branch.slug)}/slots?date=${date}&party=${party}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? (r.json() as Promise<SlotsResponse>) : Promise.reject(new Error(String(r.status)))))
      .then((d) => setLoaded({ key, data: d }))
      .catch((e: unknown) => {
        if (!(e instanceof DOMException && e.name === "AbortError")) setLoaded({ key, data: null });
      });
    return () => ctrl.abort();
  }, [branch.slug, date, party, key]);

  // 进入第 3 步时自动聚焦姓名框，减少一步点按。
  useEffect(() => {
    if (step === 3) {
      const id = requestAnimationFrame(() => nameRef.current?.focus());
      return () => cancelAnimationFrame(id);
    }
  }, [step]);

  const now = useNow(retryAt > 0);
  const waitMs = Math.max(0, retryAt - now);

  const time = useCallback(
    (iso: string) => format.dateTime(new Date(iso), { hour: "numeric", minute: "2-digit", timeZone: branch.timeZone }),
    [format, branch.timeZone],
  );
  const day = (d: string, opts: Pick<Intl.DateTimeFormatOptions, "weekday" | "day" | "month">) =>
    format.dateTime(calendarDay(d), { ...opts, timeZone: "UTC" });
  const guests = (n: number) => t("guestCount", { count: n });

  const groups = useMemo(() => {
    const slots = data?.slots ?? [];
    const lunch = slots.filter((s) => isLunch(zonedParts(new Date(s), branch.timeZone).minutes));
    return { lunch, dinner: slots.filter((s) => !lunch.includes(s)) };
  }, [data, branch.timeZone]);

  // 第 1 步只展示单行 7 天，避免 14 张卡片铺满屏幕；更远日期走右上角原生日期选择器。
  const weekStrip = useMemo(() => stripDates(today, limits.maxDaysAhead).slice(0, 7), [today, limits.maxDaysAhead]);
  const quickParties = useMemo(
    () => [2, 3, 4, 6, 8].filter((n) => n >= limits.minParty && n <= limits.maxParty),
    [limits.minParty, limits.maxParty],
  );

  const hasBothMeals = groups.lunch.length > 0 && groups.dinner.length > 0;
  const activeFilter: MealFilter = hasBothMeals ? mealFilter : "all";
  const shownSlots =
    activeFilter === "lunch"
      ? groups.lunch
      : activeFilter === "dinner"
        ? groups.dinner
        : (data?.slots ?? []);

  const chooseSlot = (iso: string) => {
    setSlot(iso);
    setAlert(null);
    setStep(3);
  };
  const changeDate = (d: string) => {
    if (d < today || !d) return;
    setDate(d);
    setSlot(null);
    setAlert(null);
  };
  const changeParty = (n: number) => {
    setParty(Math.min(Math.max(n, limits.minParty), limits.maxParty));
    setSlot(null);
    setAlert(null);
  };
  const refresh = () => setReloads((n) => n + 1);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!slot || submitting || waitMs > 0) return;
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

    const fingerprint = [slot, party, guestName, e164, guestNote].join("|");
    if (attempt.current?.fingerprint !== fingerprint) attempt.current = { fingerprint, key: newIdempotencyKey() };
    const idempotencyKey = attempt.current.key;

    setSubmitting(true);
    setAlert(null);
    try {
      const r = await submit({ slug: branch.slug, startAt: slot, partySize: party, guestName, phone, note: guestNote, locale, idempotencyKey });
      if (r.ok) {
        attempt.current = null;
        leaving.current = true;
        router.replace(`/book/r/${r.code}`);
        return;
      }
      switch (r.reason) {
        case "invalid":
          setErrors({ name: r.field === "name", phone: r.field === "phone", note: r.field === "note" });
          if (r.field === "note") setNoteOpen(true);
          if (!r.field) setAlert({ kind: "failed" });
          break;
        case "slot_taken":
          setSlot(null);
          setAlert({ kind: "taken", alternatives: r.alternatives });
          setStep(2);
          refresh();
          break;
        case "slot_unavailable":
          setSlot(null);
          setAlert({ kind: "unavailable" });
          setStep(2);
          refresh();
          break;
        case "phone_limit":
          setAlert({ kind: "phone_limit" });
          break;
        case "rate_limited":
          setRetryAt(Date.now() + r.retryAfterSeconds * 1000);
          setAlert({ kind: "rate_limited" });
          break;
        case "idempotency_conflict":
          attempt.current = null;
          setAlert({ kind: "failed" });
          break;
      }
    } catch {
      setAlert({ kind: "network" });
    } finally {
      if (!leaving.current) setSubmitting(false);
    }
  }

  const dateText = day(date, { weekday: "short", day: "numeric", month: "short" });
  const partyDateSummary = `${guests(party)} · ${dateText}`;
  const fullSummary = slot ? `${partyDateSummary} · ${time(slot)}` : partyDateSummary;
  const confirmLabel = submitting ? t("confirming") : waitMs > 0 ? t("retryIn", { time: clock(waitMs) }) : t("confirm");
  const showNoteField = noteOpen || note.length > 0 || Boolean(errors.note);

  const phoneArgs = branch.phone
    ? {
        phone: branch.phone,
        call: (chunks: ReactNode) => (
          <a href={`tel:${branch.phone!.replace(/\s/g, "")}`} className="font-medium text-primary underline-offset-4 hover:underline">
            {chunks}
          </a>
        ),
      }
    : null;

  const steps: { id: Step; label: string }[] = [
    { id: 1, label: t("steps.partyDate") },
    { id: 2, label: t("steps.time") },
    { id: 3, label: t("steps.details") },
  ];

  const canJumpTo = (target: Step) => {
    if (target === 1) return true;
    if (target === 2) return true;
    return target === 3 && Boolean(slot);
  };

  return (
    <div className="mx-auto max-w-xl space-y-5 pb-10 animate-fade-up">
      {/* 极简门店抬头 */}
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-semibold tracking-tight text-balance sm:text-3xl">{branch.name}</h1>
          {branch.address && (
            <p className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground sm:text-sm">
              <MapPin aria-hidden className="size-3.5 shrink-0 text-brand" />
              <span className="truncate">{branch.address}</span>
            </p>
          )}
        </div>
        {canChangeBranch && (
          <Link
            href="/book"
            className="inline-flex h-8 shrink-0 items-center rounded-full border bg-card px-3 text-xs font-medium text-primary shadow-xs transition-colors hover:border-primary/40 hover:bg-brand-soft"
          >
            {t("changeBranch")}
          </Link>
        )}
      </header>

      {/* 可点击的三步引导导航条 */}
      <nav aria-label={t("title")}>
        <ol className="grid grid-cols-3 gap-1.5 rounded-2xl border bg-card/85 p-1.5 shadow-xs backdrop-blur-sm">
          {steps.map((item) => {
            const done = item.id < step || (item.id === 2 && Boolean(slot) && step === 3);
            const active = item.id === step;
            const clickable = canJumpTo(item.id);
            return (
              <li key={item.id}>
                <button
                  type="button"
                  disabled={!clickable}
                  aria-current={active ? "step" : undefined}
                  onClick={() => clickable && setStep(item.id)}
                  className={cn(
                    "flex h-10 w-full items-center justify-center gap-2 rounded-xl px-2 text-xs font-medium transition-all outline-none focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50",
                    active
                      ? "bg-primary text-primary-foreground shadow-xs"
                      : done
                        ? "bg-brand-soft/80 text-brand hover:bg-brand-soft"
                        : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                  )}
                >
                  <span
                    className={cn(
                      "flex size-5 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold tabular-nums",
                      active
                        ? "bg-primary-foreground/20 text-primary-foreground"
                        : done
                          ? "bg-primary text-primary-foreground"
                          : "bg-muted text-muted-foreground",
                    )}
                  >
                    {done ? <Check aria-hidden className="size-3" /> : item.id}
                  </span>
                  <span className="truncate">{item.label}</span>
                </button>
              </li>
            );
          })}
        </ol>
      </nav>

      {/* 主引导卡片：每一屏只呈现当前一步 */}
      <div className="relative overflow-hidden rounded-3xl border bg-card p-5 shadow-md sm:p-6">
        {/* ================= STEP 1: 人数与日期 ================= */}
        {step === 1 && (
          <div key="step-1" className="space-y-6 animate-fade-up">
            <section aria-labelledby="guests-label" className="space-y-2.5">
              <h2 id="guests-label" className="flex items-center gap-1.5 text-sm font-semibold">
                <Users aria-hidden className="size-4 text-brand" />
                {t("guests")}
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex h-11 items-center gap-1 rounded-xl border bg-background px-1 shadow-xs">
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label={t("fewer")}
                    disabled={party <= limits.minParty}
                    onClick={() => changeParty(party - 1)}
                    className="size-9 rounded-lg transition-transform active:scale-90"
                  >
                    <Minus aria-hidden className="size-4" />
                  </Button>
                  <p key={party} aria-live="polite" className="min-w-16 text-center text-sm font-semibold tabular-nums animate-pop-bump">
                    {guests(party)}
                  </p>
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label={t("more")}
                    disabled={party >= limits.maxParty}
                    onClick={() => changeParty(party + 1)}
                    className="size-9 rounded-lg transition-transform active:scale-90"
                  >
                    <Plus aria-hidden className="size-4" />
                  </Button>
                </div>
                {quickParties.length > 1 && (
                  <div className="flex flex-wrap gap-1.5">
                    {quickParties.map((n) => {
                      const selected = party === n;
                      return (
                        <button
                          key={n}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => changeParty(n)}
                          className={cn(
                            "h-11 min-w-11 rounded-xl border px-3 text-sm font-medium tabular-nums transition-all outline-none select-none active:scale-95 focus-visible:ring-3 focus-visible:ring-ring/50",
                            selected
                              ? "border-primary bg-brand-soft text-brand shadow-xs"
                              : "bg-background text-muted-foreground hover:border-primary/40 hover:text-foreground",
                          )}
                        >
                          {n}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
              {party >= limits.maxParty && (
                <p className="text-xs text-muted-foreground">
                  {phoneArgs ? t.rich("largeParty", { max: limits.maxParty, ...phoneArgs }) : t("largePartyNoPhone", { max: limits.maxParty })}
                </p>
              )}
            </section>

            <section aria-labelledby="date-label" className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h2 id="date-label" className="flex items-center gap-1.5 text-sm font-semibold">
                  <Calendar aria-hidden className="size-4 text-brand" />
                  {t("date")}
                </h2>
                {limits.maxDaysAhead >= STRIP_DAYS && (
                  <label className="inline-flex items-center text-xs text-muted-foreground">
                    <span className="sr-only">{t("anotherDate")}</span>
                    <input
                      type="date"
                      aria-label={t("anotherDate")}
                      value={date}
                      min={today}
                      max={addDays(today, limits.maxDaysAhead)}
                      onChange={(e) => changeDate(e.target.value)}
                      className="h-8 rounded-lg border bg-background px-2.5 text-xs font-medium text-foreground shadow-xs outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
                    />
                  </label>
                )}
              </div>
              <div className="-mx-5 flex scroll-px-5 snap-x gap-1.5 overflow-x-auto px-5 pb-0.5 [scrollbar-width:none] sm:mx-0 sm:grid sm:grid-cols-7 sm:overflow-visible sm:px-0 [&::-webkit-scrollbar]:hidden">
                {weekStrip.map((d, i) => {
                  const selected = d === date;
                  return (
                    <button
                      key={d}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => changeDate(d)}
                      className={cn(
                        "flex h-16 min-w-14 shrink-0 snap-start flex-col items-center justify-center rounded-2xl border px-1.5 transition-all duration-150 outline-none select-none active:scale-[0.96] focus-visible:ring-3 focus-visible:ring-ring/50 sm:min-w-0",
                        selected
                          ? "border-primary bg-primary text-primary-foreground shadow-sm ring-2 ring-primary/20"
                          : "bg-background hover:border-primary/45 hover:bg-brand-soft",
                      )}
                    >
                      <span className={cn("text-[11px] leading-none", selected ? "text-primary-foreground/85" : "text-muted-foreground")}>
                        {i === 0 ? t("today") : i === 1 ? t("tomorrow") : day(d, { weekday: "short" })}
                      </span>
                      <span className="mt-1.5 text-lg leading-none font-semibold tabular-nums">{Number(d.slice(8))}</span>
                    </button>
                  );
                })}
              </div>
            </section>

            <div className="pt-1">
              <Button
                type="button"
                size="lg"
                onClick={() => setStep(2)}
                className="group h-12 w-full rounded-xl text-base font-semibold shadow-sm transition-all active:scale-[0.98]"
              >
                <span>{t("steps.next")} · {t("steps.time")}</span>
                <ArrowRight aria-hidden className="size-4 transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" />
              </Button>
            </div>
          </div>
        )}

        {/* ================= STEP 2: 选择时段 ================= */}
        {step === 2 && (
          <div key="step-2" aria-busy={loading} className="space-y-5 animate-fade-up">
            <div className="flex items-center justify-between gap-2 border-b pb-3.5">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <ArrowLeft aria-hidden className="size-3.5" />
                {t("steps.back")}
              </button>
              <span className="rounded-full bg-brand-soft px-3 py-1 text-xs font-semibold text-brand tabular-nums">
                {partyDateSummary}
              </span>
            </div>

            {alert?.kind === "taken" && (
              <Notice title={t("alerts.takenTitle")}>
                {alert.alternatives.length > 0 ? (
                  <div className="space-y-2.5">
                    <p>{t("alerts.takenBody")}</p>
                    <div className="flex flex-wrap gap-2">
                      {alert.alternatives.map((iso) => (
                        <button
                          key={iso}
                          type="button"
                          onClick={() => chooseSlot(iso)}
                          className="h-9 rounded-xl border bg-card px-3.5 text-sm font-medium text-foreground tabular-nums transition-colors hover:border-primary/40 hover:bg-brand-soft"
                        >
                          {time(iso)}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <p>{t("alerts.takenNone", { date: dateText, guests: guests(party) })}</p>
                )}
              </Notice>
            )}
            {alert?.kind === "unavailable" && (
              <Notice title={t("alerts.unavailableTitle")}>
                <p>{t("alerts.unavailableBody")}</p>
              </Notice>
            )}

            {loading ? (
              <div className="space-y-2">
                {Array.from({ length: 5 }, (_, i) => (
                  <Skeleton key={i} className="h-12 w-full rounded-xl" />
                ))}
              </div>
            ) : !data ? (
              <Notice icon={<WifiOff aria-hidden className="size-5" />} title={t("loadFailed.title")}>
                <div className="space-y-2.5">
                  <p>{t("loadFailed.body")}</p>
                  <Button type="button" variant="outline" onClick={refresh} className="h-9 rounded-xl px-4 text-sm">
                    {t("loadFailed.retry")}
                  </Button>
                </div>
              </Notice>
            ) : data.slots.length === 0 ? (
              <div className="rounded-2xl border border-dashed p-6 text-center">
                <div className="mx-auto flex size-11 items-center justify-center rounded-xl bg-muted text-muted-foreground">
                  <CalendarX2 aria-hidden className="size-5" />
                </div>
                <h3 className="mt-3 text-sm font-semibold">{t("empty.title", { date: dateText })}</h3>
                {data.nextDates.length > 0 ? (
                  <>
                    <p className="mx-auto mt-1 max-w-sm text-xs text-muted-foreground">{t("empty.body", { guests: guests(party) })}</p>
                    <div className="mt-4 flex flex-wrap justify-center gap-2">
                      {data.nextDates.map((d) => (
                        <button
                          key={d}
                          type="button"
                          onClick={() => changeDate(d)}
                          className="h-10 rounded-xl border bg-background px-3.5 text-xs font-medium transition-colors hover:border-primary/40 hover:bg-brand-soft"
                        >
                          {day(d, { weekday: "short", day: "numeric", month: "short" })}
                        </button>
                      ))}
                    </div>
                  </>
                ) : (
                  <p className="mx-auto mt-1 max-w-sm text-xs text-muted-foreground">
                    {t("empty.nothingNearby", { guests: guests(party) })}{" "}
                    {phoneArgs && t.rich("empty.call", phoneArgs)}
                  </p>
                )}
              </div>
            ) : (
              <div className="space-y-3">
                {hasBothMeals && (
                  <div role="tablist" aria-label={t("time")} className="grid grid-cols-3 gap-1 rounded-xl bg-muted/70 p-1">
                    {(["all", "lunch", "dinner"] as const).map((m) => {
                      const active = activeFilter === m;
                      const count = m === "all" ? data.slots.length : m === "lunch" ? groups.lunch.length : groups.dinner.length;
                      const Icon = m === "all" ? Clock : m === "lunch" ? Sun : Moon;
                      const label = m === "all" ? t("time") : t(m);
                      return (
                        <button
                          key={m}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => setMealFilter(m)}
                          className={cn(
                            "flex h-9 items-center justify-center gap-1.5 rounded-lg text-xs font-medium transition-all outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:text-sm",
                            active ? "bg-card text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          <Icon aria-hidden className={cn("size-3.5 shrink-0", active && "text-brand")} />
                          <span className="truncate">{label}</span>
                          <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* 可自由滚动选择的时间列表：卡片高度恒定，不堆砌满屏按钮 */}
                <ul role="listbox" aria-label={t("time")} className="max-h-72 space-y-1.5 overflow-y-auto pr-1">
                  {shownSlots.map((iso) => {
                    const selected = iso === slot;
                    const lunch = isLunch(zonedParts(new Date(iso), branch.timeZone).minutes);
                    return (
                      <li key={iso}>
                        <button
                          type="button"
                          role="option"
                          aria-selected={selected}
                          onClick={() => chooseSlot(iso)}
                          className={cn(
                            "group flex h-12 w-full items-center justify-between gap-3 rounded-xl border px-4 text-left transition-all duration-150 outline-none select-none active:scale-[0.99] focus-visible:ring-3 focus-visible:ring-ring/50",
                            selected
                              ? "border-primary bg-brand-soft text-brand shadow-xs ring-1 ring-primary/20"
                              : "bg-background hover:border-primary/40 hover:bg-brand-soft/50",
                          )}
                        >
                          <span className="flex items-center gap-2.5">
                            <Clock aria-hidden className={cn("size-4 shrink-0", selected ? "text-brand" : "text-muted-foreground")} />
                            <span className="text-base font-semibold tabular-nums">{time(iso)}</span>
                          </span>
                          <span className="flex items-center gap-2">
                            {hasBothMeals && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                                {lunch ? <Sun aria-hidden className="size-3" /> : <Moon aria-hidden className="size-3" />}
                                {t(lunch ? "lunch" : "dinner")}
                              </span>
                            )}
                            {selected ? (
                              <Check aria-hidden className="size-4 text-brand animate-pop-bump" />
                            ) : (
                              <ChevronRight aria-hidden className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" />
                            )}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
        )}

        {/* ================= STEP 3: 联系方式确认 ================= */}
        {step === 3 && (
          <form key="step-3" id="booking-form" onSubmit={onSubmit} noValidate className="space-y-4 animate-fade-up">
            <div className="flex items-center justify-between gap-2 border-b pb-3.5">
              <button
                type="button"
                onClick={() => setStep(2)}
                className="inline-flex h-8 items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <ArrowLeft aria-hidden className="size-3.5" />
                {t("steps.back")}
              </button>
              <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-soft px-3 py-1 text-xs font-semibold text-brand tabular-nums">
                <Clock aria-hidden className="size-3" />
                {fullSummary}
              </span>
            </div>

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
                <p id="guest-name-error" className="text-xs text-destructive">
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
                <p id="guest-phone-error" className="text-xs text-destructive">
                  {t("phoneError")}
                </p>
              ) : (
                <p id="guest-phone-hint" className="text-xs text-muted-foreground">
                  {t("phoneHint")}
                </p>
              )}
            </div>

            {showNoteField ? (
              <div className="space-y-1.5 animate-fade-up">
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
                  aria-describedby="guest-note-hint"
                  className="rounded-xl bg-background/60 px-3.5 py-2.5 text-sm"
                />
                <p id="guest-note-hint" className={cn("flex justify-between gap-2 text-xs", errors.note ? "text-destructive" : "text-muted-foreground")}>
                  <span>{errors.note ? t("noteError", { max: NOTE_MAX }) : t("noteHint")}</span>
                  <span className="shrink-0 tabular-nums">
                    {note.length}/{NOTE_MAX}
                  </span>
                </p>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setNoteOpen(true)}
                className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
              >
                <Plus aria-hidden className="size-3.5" />
                {t("note")} <span className="font-normal">{t("optional")}</span>
              </button>
            )}

            {alert && alert.kind !== "taken" && alert.kind !== "unavailable" && (
              <Notice
                title={t(
                  alert.kind === "phone_limit"
                    ? "alerts.phoneLimitTitle"
                    : alert.kind === "rate_limited"
                      ? "alerts.rateLimitedTitle"
                      : alert.kind === "network"
                        ? "alerts.networkTitle"
                        : "alerts.failedTitle",
                )}
              >
                {alert.kind === "phone_limit" ? (
                  <p>{phoneArgs ? t.rich("alerts.phoneLimitCall", phoneArgs) : t("alerts.phoneLimitBody")}</p>
                ) : alert.kind === "rate_limited" ? (
                  <p>{t("alerts.rateLimitedBody", { time: clock(waitMs) })}</p>
                ) : (
                  <p>{t(alert.kind === "network" ? "alerts.networkBody" : "alerts.failedBody")}</p>
                )}
              </Notice>
            )}

            <div className="space-y-3 pt-1">
              {/* PDPA 告知（M6.3，D24）：用途 + 保留期，一行小字，不要求勾选。 */}
              <p className="text-xs leading-relaxed text-muted-foreground">{t("privacy")}</p>
              <Button
                type="submit"
                size="lg"
                disabled={!slot || submitting || waitMs > 0}
                className="h-12 w-full rounded-xl text-base font-semibold shadow-sm transition-all active:scale-[0.98]"
              >
                {confirmLabel}
              </Button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}

function Notice({ title, icon, children }: { title: ReactNode; icon?: ReactNode; children: ReactNode }) {
  return (
    <div role="alert" className="flex gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 p-4 text-sm">
      <span className="mt-0.5 shrink-0 text-destructive">{icon ?? <TriangleAlert aria-hidden className="size-5" />}</span>
      <div className="min-w-0 flex-1 space-y-1.5">
        <p className="font-semibold">{title}</p>
        <div className="text-muted-foreground">{children}</div>
      </div>
    </div>
  );
}
