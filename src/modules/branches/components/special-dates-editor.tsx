"use client";

import { CalendarOff, Plus, Trash2 } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { DateField } from "@/components/date-field";
import { EmptyState } from "@/components/empty-state";
import { FormSection } from "@/components/form-section";
import { SaveBar } from "@/components/save-bar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { isoWeekdayOf, timeToMinutes } from "@/lib/time";
import { findOverlap, type DayPeriod, type SpecialDate, type WeeklyPeriod } from "../hours";
import { AffectedBookingsNotice, type AffectedBookings } from "./affected-bookings";
import { TimeInput } from "./hours-editor";

export type SaveSpecialDatesResult = { ok: true } | { ok: false; error: "invalid" } | { ok: false; error: "affected"; affected: AffectedBookings };

type PeriodRow = DayPeriod & { key: number };
type Row = { key: number; date: string; closed: boolean; periods: PeriodRow[]; note: string };

let nextKey = 0;
const toRow = (e: SpecialDate): Row => ({
  key: nextKey++,
  date: e.date,
  closed: e.periods.length === 0,
  periods: e.periods.map((p) => ({ ...p, key: nextKey++ })),
  note: e.note,
});
const toEntries = (rows: Row[]): SpecialDate[] =>
  rows.map((r) => ({
    date: r.date,
    periods: r.closed ? [] : r.periods.map(({ opensAt, closesAt }) => ({ opensAt, closesAt })),
    note: r.note.trim(),
  }));

/**
 * 特殊日期编辑器：某天休息，或当天改用另一组营业时段（整天替换那天的每周时段）。
 * 只列出今天（门店本地）及以后的日期；校验规则和服务端一致（日期不重复、不早于今天、时段不重叠），服务端保存时还会再校验一次。
 */
export function SpecialDatesEditor({
  initial,
  weekly,
  today,
  timeZone,
  action,
}: {
  initial: SpecialDate[];
  weekly: WeeklyPeriod[];
  today: string;
  timeZone: string;
  action: (entries: SpecialDate[], confirmed?: number[]) => Promise<SaveSpecialDatesResult>;
}) {
  const t = useTranslations("SpecialDates");
  const locale = useLocale();
  const format = useFormatter();
  const [rows, setRows] = useState<Row[]>(() => initial.map(toRow));
  const [saved, setSaved] = useState(() => JSON.stringify(initial));
  const [pending, startTransition] = useTransition();

  const timeLabel = (hhmm: string) =>
    format.dateTime(new Date(Date.UTC(2024, 0, 1, Math.floor(timeToMinutes(hhmm) / 60), timeToMinutes(hhmm) % 60)), {
      hour: "numeric",
      minute: "2-digit",
      timeZone: "UTC",
    });
  const longDate = (date: string) =>
    new Intl.DateTimeFormat(locale, { weekday: "long", year: "numeric", month: "long", day: "numeric", timeZone: "UTC" }).format(
      Date.parse(`${date}T00:00:00Z`),
    );
  const regularHours = (date: string) => {
    const day = weekly.filter((p) => p.weekday === isoWeekdayOf(date)).sort((a, b) => a.opensAt.localeCompare(b.opensAt));
    return day.length === 0 ? t("normallyClosed") : t("normally", { hours: day.map((p) => `${timeLabel(p.opensAt)}–${timeLabel(p.closesAt)}`).join(", ") });
  };

  // 每一行的日期问题，和每个时段的问题（没填完、同一时刻、重叠）。
  const problems = useMemo(() => {
    const dateProblem = new Map<number, string>();
    const periodProblem = new Map<number, string>(); // key = 时段 key
    const rowProblem = new Map<number, string>(); // 整行问题（改时段却没有时段）
    const seen = new Map<string, number>();
    let emptyDates = 0;
    for (const r of rows) {
      if (!r.date) emptyDates += 1; // 刚加的空行：只提示，不标红
      else if (r.date < today) dateProblem.set(r.key, t("errors.past"));
      else if (seen.has(r.date)) dateProblem.set(r.key, t("errors.duplicate"));
      else seen.set(r.date, r.key);
      if (r.closed) continue;
      if (r.periods.length === 0) rowProblem.set(r.key, t("errors.noPeriods"));
      for (const p of r.periods) {
        if (!p.opensAt || !p.closesAt) periodProblem.set(p.key, t("errors.incomplete"));
        else if (p.opensAt === p.closesAt) periodProblem.set(p.key, t("errors.sameTime"));
      }
      const valid = r.periods.filter((p) => !periodProblem.has(p.key));
      // findOverlap 返回的就是传入的对象（带着 key），两段都标红。
      const clash = findOverlap(valid.map((p) => ({ ...p, weekday: 1 })));
      for (const c of clash ?? []) periodProblem.set((c as unknown as PeriodRow).key, t("errors.overlap"));
    }
    const count = dateProblem.size + periodProblem.size + rowProblem.size;
    return { dateProblem, periodProblem, rowProblem, count, blocking: count + emptyDates };
  }, [rows, today, t]);

  const current = JSON.stringify(toEntries(rows));
  const dirty = current !== saved;
  // 受影响预订的名单只对算它时的那份日期有效：一改就收起，确认作废。
  const [impact, setImpact] = useState<{ key: string; affected: AffectedBookings } | null>(null);
  if (impact && impact.key !== current) setImpact(null);
  const patch = (key: number, p: Partial<Row>) => setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...p } : r)));
  const patchPeriod = (rowKey: number, key: number, p: Partial<DayPeriod>) =>
    setRows((rs) => rs.map((r) => (r.key === rowKey ? { ...r, periods: r.periods.map((x) => (x.key === key ? { ...x, ...p } : x)) } : r)));

  // 默认值：新日期留空等人选；切到「改时段」时先套用那天的每周时段，没有就 11:30–22:00。
  const addDate = () => setRows((rs) => [...rs, { key: nextKey++, date: "", closed: true, periods: [], note: "" }]);
  const setClosed = (r: Row, closed: boolean) => {
    if (closed || r.periods.length > 0) return patch(r.key, { closed });
    const seed = weekly.filter((p) => r.date && p.weekday === isoWeekdayOf(r.date));
    const periods = (seed.length > 0 ? seed : [{ weekday: 1, opensAt: "11:30", closesAt: "22:00" }]).map((p) => ({
      opensAt: p.opensAt,
      closesAt: p.closesAt,
      key: nextKey++,
    }));
    patch(r.key, { closed: false, periods });
  };
  const addPeriod = (r: Row) => {
    const last = r.periods.at(-1);
    const close = last?.closesAt ? timeToMinutes(last.closesAt) : 12 * 60;
    const hhmm = (m: number) => `${String(Math.floor((m % 1440) / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
    patch(r.key, { periods: [...r.periods, { key: nextKey++, opensAt: hhmm(close + 60), closesAt: hhmm(close + 240) }] });
  };

  const save = (confirmed?: number[]) =>
    startTransition(async () => {
      const entries = toEntries(rows);
      try {
        const result = await action(entries, confirmed);
        if (result.ok) {
          setSaved(JSON.stringify(entries));
          setImpact(null);
          toast.success(t("saved"));
        } else if (result.error === "affected") setImpact({ key: JSON.stringify(entries), affected: result.affected });
        else toast.error(t("errors.rejected"));
      } catch {
        toast.error(t("errors.failed"));
      }
    });

  return (
    <div data-settings-form className="space-y-6">
      {rows.length === 0 ? (
        <EmptyState
          icon={CalendarOff}
          title={t("emptyTitle")}
          description={t("emptyBody")}
          action={
            <Button className="h-10" onClick={addDate}>
              <Plus aria-hidden />
              {t("addDate")}
            </Button>
          }
        />
      ) : (
        <FormSection wide flush title={t("listTitle")} description={`${t("timeZoneNote", { timeZone: timeZone.replaceAll("_", " ") })} ${t("carryNote")}`}>
        <ul className="divide-y">
          {rows.map((r) => {
            const dateProblem = problems.dateProblem.get(r.key);
            const rowProblem = problems.rowProblem.get(r.key);
            return (
              <li key={r.key} className="space-y-4 p-4 sm:p-5">
                <div className="flex flex-wrap items-start gap-3">
                  <div className="min-w-48 flex-1 space-y-1.5">
                    <DateField
                      label={t("date")}
                      min={today}
                      value={r.date}
                      onChange={(date) => patch(r.key, { date })}
                      invalid={!!dateProblem}
                      missing={!r.date}
                      className="w-full max-w-60"
                    />
                    {dateProblem ? (
                      <p role="alert" className="text-sm text-destructive">
                        {dateProblem}
                      </p>
                    ) : (
                      <p className="text-sm text-muted-foreground">
                        {r.date ? `${longDate(r.date)} · ${regularHours(r.date)}` : t("errors.pickDate")}
                      </p>
                    )}
                  </div>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="size-10 shrink-0 text-muted-foreground"
                    aria-label={t("removeDate")}
                    title={t("removeDate")}
                    onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
                  >
                    <Trash2 />
                  </Button>
                </div>

                <div role="group" aria-label={t("mode")} className="flex flex-wrap gap-2">
                  <Button variant={r.closed ? "default" : "outline"} aria-pressed={r.closed} className="h-10" onClick={() => setClosed(r, true)}>
                    {t("closedAllDay")}
                  </Button>
                  <Button variant={r.closed ? "outline" : "default"} aria-pressed={!r.closed} className="h-10" onClick={() => setClosed(r, false)}>
                    {t("specialHours")}
                  </Button>
                </div>

                {!r.closed && (
                  <div className="space-y-2">
                    {r.periods.map((p) => {
                      const problem = problems.periodProblem.get(p.key);
                      const overnight = p.opensAt && p.closesAt && timeToMinutes(p.closesAt) < timeToMinutes(p.opensAt);
                      return (
                        <div key={p.key} className="space-y-1">
                          <div className="flex items-center gap-1 sm:gap-2">
                            <TimeInput label={t("opensAt")} value={p.opensAt} invalid={!!problem} onChange={(v) => patchPeriod(r.key, p.key, { opensAt: v })} />
                            <span aria-hidden className="shrink-0 text-muted-foreground">
                              –
                            </span>
                            <TimeInput label={t("closesAt")} value={p.closesAt} invalid={!!problem} onChange={(v) => patchPeriod(r.key, p.key, { closesAt: v })} />
                            <Button
                              variant="ghost"
                              size="icon"
                              className="size-10 shrink-0 text-muted-foreground"
                              aria-label={t("removePeriod")}
                              title={t("removePeriod")}
                              onClick={() => patch(r.key, { periods: r.periods.filter((x) => x.key !== p.key) })}
                            >
                              <Trash2 />
                            </Button>
                          </div>
                          {problem ? (
                            <p role="alert" className="text-sm text-destructive">
                              {problem}
                            </p>
                          ) : (
                            overnight && <p className="text-sm text-muted-foreground">{t("overnight", { time: timeLabel(p.closesAt) })}</p>
                          )}
                        </div>
                      );
                    })}
                    {rowProblem && (
                      <p role="alert" className="text-sm text-destructive">
                        {rowProblem}
                      </p>
                    )}
                    <Button variant="ghost" className="h-10" data-invalid={rowProblem ? true : undefined} onClick={() => addPeriod(r)} disabled={r.periods.length >= 4}>
                      <Plus aria-hidden />
                      {t("addPeriod")}
                    </Button>
                  </div>
                )}

                <Input
                  aria-label={t("note")}
                  placeholder={t("notePlaceholder")}
                  maxLength={80}
                  value={r.note}
                  onChange={(e) => patch(r.key, { note: e.target.value })}
                  className="h-10 max-w-md"
                />
              </li>
            );
          })}
        </ul>
        <div className="border-t p-3">
          <Button variant="outline" className="h-10" onClick={addDate}>
            <Plus aria-hidden />
            {t("addDate")}
          </Button>
        </div>
        </FormSection>
      )}

      {impact && <AffectedBookingsNotice affected={impact.affected} pending={pending} onBack={() => setImpact(null)} onConfirm={() => save(impact.affected.ids)} />}

      {/* 一个日期都没有、也没删过什么时，只留上面的空状态。 */}
      {(rows.length > 0 || dirty) && (
        <SaveBar
          dirty={dirty}
          pending={pending}
          problems={problems.blocking}
          label={t("save")}
          onSave={save}
          onDiscard={() => setRows((JSON.parse(saved) as SpecialDate[]).map(toRow))}
        />
      )}
    </div>
  );
}
