"use client";

// 「选日期 + 选时间」两块界面：订座页和确认页的改时间面板共用。
import { CalendarDays, CalendarX2, ChevronDown, Moon, Sun, TriangleAlert, WifiOff } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { addDays, zonedParts } from "@/lib/time";
import { cn } from "@/lib/utils";
import { calendarDay, isLunch, stripDates } from "./booking-dates";
import type { SlotsResponse } from "./booking-types";

export const chip =
  "rounded-xl border text-sm font-medium tabular-nums transition-colors outline-none select-none focus-visible:ring-3 focus-visible:ring-ring/50 active:scale-[0.97] motion-reduce:active:scale-100";
export const chipIdle = "bg-background hover:border-primary/45 hover:bg-brand-soft";
export const chipOn = "border-primary bg-primary text-primary-foreground shadow-xs";

/** 可订时段：key 变了（换日期、换人数）或 refresh() 就重新取；旧请求的结果丢掉。data = null 且不在加载 = 失败。 */
export function useSlots(key: string, load: (signal: AbortSignal) => Promise<SlotsResponse>) {
  const [reloads, setReloads] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; data: SlotsResponse | null } | null>(null);
  const loader = useRef(load);
  useEffect(() => {
    loader.current = load;
  });
  const full = `${key}|${reloads}`;
  useEffect(() => {
    const ctrl = new AbortController();
    const done = (data: SlotsResponse | null) => !ctrl.signal.aborted && setLoaded({ key: full, data });
    loader.current(ctrl.signal).then(done, () => done(null));
    return () => ctrl.abort();
  }, [full]);
  const current = loaded?.key === full ? loaded : null;
  return { loading: !current, data: current?.data ?? null, refresh: () => setReloads((n) => n + 1) };
}

/** 日历日的本地化写法（按 UTC 格式化，浏览器时区不会让日期错一天）。 */
export function useDayText() {
  const format = useFormatter();
  return (date: string) => format.dateTime(calendarDay(date), { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}

/** 文案里 <call>{phone}</call> 的参数：点了直接拨号。行内元素的上下内边距只扩大点击区域（44px），不撑开行距。 */
export const callArgs = (phone: string) => ({
  phone,
  call: (chunks: ReactNode) => (
    <a href={`tel:${phone.replace(/\s/g, "")}`} className="py-3.5 font-medium whitespace-nowrap text-primary underline underline-offset-4">
      {chunks}
    </a>
  ),
});

/**
 * 日期条（14 天）+ 更远日期的下拉。不用原生日期框：它按浏览器语言显示（中文界面里会出现 12/22/2026），
 * 下拉里的日期由页面自己格式化。手机横向滑动，≥640px 排成两行不滚动。
 */
export function DatePicker({ today, maxDaysAhead, value, onChange }: { today: string; maxDaysAhead: number; value: string; onChange: (date: string) => void }) {
  const t = useTranslations("Booking");
  const format = useFormatter();
  const dayText = useDayText();
  const strip = stripDates(today, maxDaysAhead);
  const later = Array.from({ length: Math.max(0, maxDaysAhead + 1 - strip.length) }, (_, i) => addDays(today, strip.length + i));
  const beyond = value > strip.at(-1)!;

  return (
    <div className="space-y-2">
      <div role="group" aria-label={t("date")} className="-mx-4 flex scroll-px-4 snap-x gap-1.5 overflow-x-auto px-4 py-0.5 [scrollbar-width:none] sm:mx-0 sm:grid sm:grid-cols-7 sm:overflow-visible sm:px-0 [&::-webkit-scrollbar]:hidden">
        {strip.map((d, i) => (
          <button
            key={d}
            type="button"
            aria-pressed={d === value}
            onClick={() => onChange(d)}
            className={cn(chip, "flex h-16 min-w-14 shrink-0 snap-start flex-col items-center justify-center px-1 sm:min-w-0", d === value ? chipOn : chipIdle)}
          >
            <span className="text-[11px] leading-none whitespace-nowrap">
              {i === 0 ? t("today") : i === 1 ? t("tomorrow") : format.dateTime(calendarDay(d), { weekday: "short", timeZone: "UTC" })}
            </span>
            <span className="mt-1.5 text-lg leading-none font-semibold">{Number(d.slice(8))}</span>
          </button>
        ))}
      </div>
      {later.length > 0 && (
        <label className="relative flex">
          <span className="sr-only">{t("moreDates")}</span>
          <CalendarDays aria-hidden className={cn("pointer-events-none absolute top-3.5 left-3 size-4", beyond ? "text-primary-foreground" : "text-muted-foreground")} />
          <select
            value={beyond ? value : ""}
            onChange={(e) => e.target.value && onChange(e.target.value)}
            className={cn(chip, "h-11 w-full cursor-pointer appearance-none pr-9 pl-9", beyond ? chipOn : chipIdle)}
          >
            <option value="">{t("moreDates")}</option>
            {later.map((d) => (
              <option key={d} value={d}>
                {dayText(d)}
              </option>
            ))}
          </select>
          <ChevronDown aria-hidden className={cn("pointer-events-none absolute top-3.5 right-3 size-4", beyond ? "text-primary-foreground" : "text-muted-foreground")} />
        </label>
      )}
    </div>
  );
}

/** 时段格：午市 / 晚市分组（按最早的那个时间排先后），全部展开，不在框里滚动。没数据时给加载、失败、订满三种状态。 */
export function SlotPanel({
  slots,
  date,
  guests,
  phone,
  timeZone,
  selected,
  onPick,
  onDate,
}: {
  slots: ReturnType<typeof useSlots>;
  date: string;
  guests: number;
  phone: string | null;
  timeZone: string;
  /** 已选时间（ISO）。 */
  selected: string | null;
  onPick: (iso: string) => void;
  onDate: (date: string) => void;
}) {
  const t = useTranslations("Booking");
  const format = useFormatter();
  const dayText = useDayText();
  const { data, loading } = slots;

  if (loading) {
    return (
      <div aria-busy className="grid grid-cols-3 gap-2 sm:grid-cols-4">
        {Array.from({ length: 8 }, (_, i) => (
          <Skeleton key={i} className="h-11 rounded-xl" />
        ))}
      </div>
    );
  }
  if (!data) {
    return (
      <Notice icon={<WifiOff aria-hidden className="size-5" />} title={t("loadFailed.title")}>
        <p>{t("loadFailed.body")}</p>
        <Button type="button" variant="outline" onClick={slots.refresh} className="mt-2.5 h-11 rounded-xl px-4">
          {t("loadFailed.retry")}
        </Button>
      </Notice>
    );
  }
  if (data.slots.length === 0) {
    const guestText = t("guestCount", { count: guests });
    return (
      <div className="rounded-2xl border border-dashed p-5 text-center text-sm">
        <CalendarX2 aria-hidden className="mx-auto size-6 text-muted-foreground" />
        <h3 className="mt-2 font-semibold">{t("empty.title", { date: dayText(date) })}</h3>
        {data.nextDates.length > 0 ? (
          <>
            <p className="mt-1 text-muted-foreground">{t("empty.body", { guests: guestText })}</p>
            <div className="mt-3 flex flex-wrap justify-center gap-2">
              {data.nextDates.map((d) => (
                <button key={d} type="button" onClick={() => onDate(d)} className={cn(chip, chipIdle, "h-11 px-3.5")}>
                  {dayText(d)}
                </button>
              ))}
            </div>
          </>
        ) : (
          <p className="mt-1 text-muted-foreground">
            {t("empty.nothingNearby", { guests: guestText })} {phone && t.rich("empty.call", callArgs(phone))}
          </p>
        )}
      </div>
    );
  }

  const lunch = data.slots.filter((s) => isLunch(zonedParts(new Date(s), timeZone).minutes));
  const groups = [
    { meal: "lunch" as const, Icon: Sun, list: lunch },
    { meal: "dinner" as const, Icon: Moon, list: data.slots.filter((s) => !lunch.includes(s)) },
  ]
    .filter((g) => g.list.length > 0)
    .sort((a, b) => a.list[0]!.localeCompare(b.list[0]!));

  return (
    <div role="group" aria-label={t("time")} className="space-y-4">
      {groups.map(({ meal, Icon, list }) => (
        <section key={meal} className="space-y-2">
          <h3 className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <Icon aria-hidden className="size-3.5" />
            {t(meal)}
          </h3>
          <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
            {list.map((iso) => (
              <button key={iso} type="button" aria-pressed={iso === selected} onClick={() => onPick(iso)} className={cn(chip, "h-11 px-1", iso === selected ? chipOn : chipIdle)}>
                {format.dateTime(new Date(iso), { hour: "numeric", minute: "2-digit", timeZone })}
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

export function Notice({ title, icon, children }: { title: string; icon?: ReactNode; children: ReactNode }) {
  return (
    <div role="alert" className="flex items-start gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 p-4 text-sm">
      <span className="mt-0.5 shrink-0 text-destructive">{icon ?? <TriangleAlert aria-hidden className="size-5" />}</span>
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{title}</p>
        <div className="mt-1 text-muted-foreground">{children}</div>
      </div>
    </div>
  );
}
