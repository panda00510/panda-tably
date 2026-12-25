"use client";

import { CopyIcon, Plus, Trash2 } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { FormSection } from "@/components/form-section";
import { SaveBar } from "@/components/save-bar";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { findOverlap, type WeeklyPeriod } from "../hours";
import { AffectedBookingsNotice, type AffectedBookings } from "./affected-bookings";

export type SaveHoursResult = { ok: true } | { ok: false; error: "invalid" } | { ok: false; error: "affected"; affected: AffectedBookings };

type Row = WeeklyPeriod & { key: number };
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;

let nextKey = 0;
const withKey = (p: WeeklyPeriod): Row => ({ ...p, key: nextKey++ });
const toMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const fromMinutes = (m: number) => {
  const d = ((m % 1440) + 1440) % 1440;
  return `${String(Math.floor(d / 60)).padStart(2, "0")}:${String(d % 60).padStart(2, "0")}`;
};
const plain = (rows: Row[]) =>
  rows
    .map(({ weekday, opensAt, closesAt }) => ({ weekday, opensAt, closesAt }))
    .sort((a, b) => a.weekday - b.weekday || a.opensAt.localeCompare(b.opensAt));

/**
 * 每周营业时段编辑器：一天可多段；关门时间 ≤ 开门时间表示营业到次日。
 * 重叠（含跨午夜、周日跨周一）在输入时就标红，和服务端用的是同一个 findOverlap；保存时服务端还会再校验一次。
 */
export function HoursEditor({
  initial,
  timeZone,
  action,
}: {
  initial: WeeklyPeriod[];
  timeZone: string;
  action: (periods: WeeklyPeriod[], confirmed?: number[]) => Promise<SaveHoursResult>;
}) {
  const t = useTranslations("HoursEditor");
  const locale = useLocale();
  const format = useFormatter();
  const [rows, setRows] = useState<Row[]>(() => initial.map(withKey));
  const [saved, setSaved] = useState(() => JSON.stringify(plain(initial.map(withKey))));
  const [pending, startTransition] = useTransition();

  const dayName = (weekday: number) =>
    new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" }).format(Date.UTC(2024, 0, weekday)); // 2024-01-01 是周一
  const timeLabel = (hhmm: string) =>
    format.dateTime(new Date(Date.UTC(2024, 0, 1, Math.floor(toMinutes(hhmm) / 60), toMinutes(hhmm) % 60)), {
      hour: "numeric",
      minute: "2-digit",
      timeZone: "UTC",
    });

  // 每一行的问题：没填完整、开关门同一时刻、和另一段重叠（指出是哪一段）。
  const problems = useMemo(() => {
    const map = new Map<number, string>();
    for (const r of rows) {
      if (!r.opensAt || !r.closesAt) map.set(r.key, t("errors.incomplete"));
      else if (r.opensAt === r.closesAt) map.set(r.key, t("errors.sameTime"));
    }
    const clash = findOverlap(rows.filter((r) => !map.has(r.key)));
    if (clash) {
      const [a, b] = clash as [Row, Row];
      const describe = (r: Row) => t("periodLabel", { day: dayName(r.weekday), from: timeLabel(r.opensAt), to: timeLabel(r.closesAt) });
      map.set(a.key, t("errors.overlap", { other: describe(b) }));
      map.set(b.key, t("errors.overlap", { other: describe(a) }));
    }
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- dayName/timeLabel 只随语种变化
  }, [rows, t, locale]);

  const current = JSON.stringify(plain(rows));
  const dirty = current !== saved;
  // 受影响预订的名单只对算它时的那份时段有效：一改就收起，确认作废。
  const [impact, setImpact] = useState<{ key: string; affected: AffectedBookings } | null>(null);
  if (impact && impact.key !== current) setImpact(null);
  const update = (key: number, patch: Partial<WeeklyPeriod>) =>
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const addPeriod = (weekday: number) =>
    setRows((rs) => {
      const sameDay = rs.filter((r) => r.weekday === weekday && r.closesAt);
      // 当天第一段默认 11:30–22:00；再加的一段从当天最晚关门后 1 小时开始、持续 3 小时，默认不和已有时段冲突。
      if (sameDay.length === 0) return [...rs, withKey({ weekday, opensAt: "11:30", closesAt: "22:00" })];
      const lastClose = Math.max(
        ...sameDay.map((r) => toMinutes(r.closesAt) + (toMinutes(r.closesAt) <= toMinutes(r.opensAt) ? 1440 : 0)),
      );
      return [...rs, withKey({ weekday, opensAt: fromMinutes(lastClose + 60), closesAt: fromMinutes(lastClose + 240) })];
    });
  const copyToAll = (weekday: number) =>
    setRows((rs) => {
      const source = rs.filter((r) => r.weekday === weekday);
      return WEEKDAYS.flatMap((d) => (d === weekday ? source : source.map((r) => withKey({ ...r, weekday: d }))));
    });

  const save = (confirmed?: number[]) =>
    startTransition(async () => {
      const periods = plain(rows);
      try {
        const result = await action(periods, confirmed);
        if (result.ok) {
          setSaved(JSON.stringify(periods));
          setImpact(null);
          toast.success(t("saved"));
        } else if (result.error === "affected") setImpact({ key: JSON.stringify(periods), affected: result.affected });
        else toast.error(t("errors.rejected"));
      } catch {
        toast.error(t("errors.failed"));
      }
    });

  return (
    <div data-settings-form className="space-y-6">
      {rows.length === 0 && (
        <p className="rounded-lg border border-status-dining/40 bg-status-dining-soft px-4 py-3 text-sm text-status-dining-foreground">
          {t("noHours")}
        </p>
      )}

      <FormSection wide flush title={t("weekly")} description={t("timeZoneNote", { timeZone: timeZone.replaceAll("_", " ") })}>
      <ul className="divide-y">
        {WEEKDAYS.map((weekday) => {
          const dayRows = rows.filter((r) => r.weekday === weekday).sort((a, b) => a.opensAt.localeCompare(b.opensAt));
          return (
            <li key={weekday} className="flex flex-col gap-3 px-3 py-4 sm:flex-row sm:items-start sm:px-5">
              <div className="flex items-center justify-between sm:block sm:w-32 sm:shrink-0 sm:pt-2">
                <span className="text-sm font-medium">{dayName(weekday)}</span>
              </div>

              <div className="min-w-0 flex-1 space-y-2">
                {dayRows.length === 0 && <p className="pt-2 text-sm text-muted-foreground">{t("closed")}</p>}
                {dayRows.map((r) => {
                  const problem = problems.get(r.key);
                  const overnight = r.opensAt && r.closesAt && toMinutes(r.closesAt) < toMinutes(r.opensAt);
                  return (
                    <div key={r.key} className="space-y-1">
                      <div className="flex items-center gap-1 sm:gap-2">
                        <TimeInput
                          label={t("opensAt", { day: dayName(weekday) })}
                          value={r.opensAt}
                          invalid={!!problem}
                          onChange={(v) => update(r.key, { opensAt: v })}
                        />
                        <span aria-hidden className="shrink-0 text-muted-foreground">
                          –
                        </span>
                        <TimeInput
                          label={t("closesAt", { day: dayName(weekday) })}
                          value={r.closesAt}
                          invalid={!!problem}
                          onChange={(v) => update(r.key, { closesAt: v })}
                        />
                        <Button
                          variant="ghost"
                          size="icon"
                          className="size-10 shrink-0 text-muted-foreground"
                          aria-label={t("remove")}
                          title={t("remove")}
                          onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))}
                        >
                          <Trash2 />
                        </Button>
                      </div>
                      {problem ? (
                        <p role="alert" className="text-sm text-destructive">
                          {problem}
                        </p>
                      ) : (
                        overnight && <p className="text-sm text-muted-foreground">{t("overnight", { time: timeLabel(r.closesAt) })}</p>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="flex shrink-0 gap-1 sm:pt-0.5">
                <Button variant="ghost" className="h-10" onClick={() => addPeriod(weekday)} disabled={dayRows.length >= 4}>
                  <Plus aria-hidden />
                  {t("addPeriod")}
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-10 text-muted-foreground"
                  aria-label={t("copyToAll", { day: dayName(weekday) })}
                  title={t("copyToAll", { day: dayName(weekday) })}
                  onClick={() => copyToAll(weekday)}
                >
                  <CopyIcon />
                </Button>
              </div>
            </li>
          );
        })}
      </ul>

      </FormSection>

      {impact && <AffectedBookingsNotice affected={impact.affected} pending={pending} onBack={() => setImpact(null)} onConfirm={() => save(impact.affected.ids)} />}

      <SaveBar
        dirty={dirty}
        pending={pending}
        problems={problems.size}
        label={t("save")}
        onSave={save}
        onDiscard={() => setRows((JSON.parse(saved) as WeeklyPeriod[]).map(withKey))}
      />
    </div>
  );
}

// 原生时间输入：手机上弹系统时间选择器，键盘可直接输入；显示 12/24 小时制跟随系统设置。
export function TimeInput({ label, value, invalid, onChange }: { label: string; value: string; invalid: boolean; onChange: (v: string) => void }) {
  return (
    <input
      type="time"
      step={300}
      aria-label={label}
      aria-invalid={invalid || undefined}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={cn(
        // 窄屏两个时间框平分一行，宽屏固定宽度
        "h-11 w-0 min-w-0 flex-1 rounded-lg border border-input bg-background pr-1 pl-2 text-sm sm:w-32 sm:flex-none sm:px-3 tabular-nums shadow-xs outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
        invalid && "border-destructive",
      )}
    />
  );
}
