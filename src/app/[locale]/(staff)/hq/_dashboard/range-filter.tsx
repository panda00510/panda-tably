import { useFormatter, useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Link } from "@/i18n/navigation";
import { cn } from "@/lib/utils";
import { MAX_RANGE_DAYS, type DateRange } from "./range";

const PRESET_LINKS = [
  { preset: "today", range: "today" },
  { preset: "7d", range: "7d" },
  { preset: "30d", range: "30d" },
] as const;

/**
 * 日期范围筛选：一行，在所有图表之上。预设是链接（地址栏即状态，可分享、可刷新），自定义是普通 GET 表单（原生日期控件）。
 * 范围是日历日，每家门店按自己的时区算（看板底部有说明）。
 */
export function RangeFilter({ range, referenceTimeZone }: { range: DateRange; referenceTimeZone: string }) {
  const t = useTranslations("Dashboard");
  const format = useFormatter();
  const day = (d: string) => format.dateTime(new Date(`${d}T00:00:00Z`), { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <nav aria-label={t("rangeLabel")} className="inline-flex rounded-xl border bg-muted/60 p-1">
          {PRESET_LINKS.map(({ preset, range: value }) => (
            <Link
              key={preset}
              href={`/hq?range=${value}`}
              aria-current={range.preset === preset ? "true" : undefined}
              className={cn(
                "flex h-8 items-center rounded-lg px-3.5 text-sm transition-all outline-none focus-visible:ring-3 focus-visible:ring-ring/50",
                range.preset === preset ? "bg-card font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {t(`presets.${preset}`)}
            </Link>
          ))}
        </nav>
        <form action="/hq" className="flex flex-wrap items-center gap-2">
          <input type="hidden" name="range" value="custom" />
          <label className="sr-only" htmlFor="dash-from">{t("from")}</label>
          <Input id="dash-from" type="date" name="from" required defaultValue={range.from} className="h-9 w-40 rounded-xl bg-card shadow-xs" />
          <span aria-hidden className="text-muted-foreground">–</span>
          <label className="sr-only" htmlFor="dash-to">{t("to")}</label>
          <Input id="dash-to" type="date" name="to" required defaultValue={range.to} className="h-9 w-40 rounded-xl bg-card shadow-xs" />
          <Button type="submit" variant={range.preset === "custom" ? "default" : "outline"} className="h-9 rounded-xl">
            {t("apply")}
          </Button>
        </form>
      </div>
      <p className="text-xs font-medium text-muted-foreground tabular-nums">
        {range.from === range.to ? day(range.from) : `${day(range.from)} – ${day(range.to)}`}
        {" · "}
        {t("rangeDays", { count: range.days.length })}
        {" · "}
        {t("referenceZone", { zone: referenceTimeZone })}
      </p>
      {range.problem && (
        <p role="status" className="rounded-xl border border-status-dining/35 bg-status-dining-soft px-3.5 py-2.5 text-sm text-status-dining-foreground">
          {t(range.problem === "tooLong" ? "problemTooLong" : "problemInvalid", { max: MAX_RANGE_DAYS })}
        </p>
      )}
    </div>
  );
}
