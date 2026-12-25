import { CalendarClock, ChevronRight, Clock, MapPin, Store } from "lucide-react";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { BranchStatusBadge } from "@/components/branch-status-badge";
import { EmptyState } from "@/components/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { localize } from "@/i18n/localized-text";
import { Link } from "@/i18n/navigation";
import { addDays, zonedParts } from "@/lib/time";
import { cn } from "@/lib/utils";
import { getOpenIntervals, isBranchOpenAt, type Branch } from "@/modules/branches";
import { getBookingRules, getBranchAvailability } from "@/modules/reservation";
import { isBookable } from "./bookable";

/** 门店卡片：营业状态、今天营业时间、2 位最早可订时间。首页和 /book 共用。 */
export async function BranchList({ branches }: { branches: Branch[] }) {
  const [t, locale, format] = await Promise.all([getTranslations("Booking"), getLocale(), getFormatter()]);
  if (branches.length === 0) return <EmptyState icon={Store} title={t("noBranches.title")} description={t("noBranches.body")} />;

  const now = new Date();
  const rows = await Promise.all(
    branches.map(async (branch) => {
      const today = zonedParts(now, branch.timezone).date;
      const [open, intervals, bookable] = await Promise.all([isBranchOpenAt(branch, now), getOpenIntervals(branch, today), isBookable(branch)]);
      const time = (d: Date) => format.dateTime(d, { hour: "numeric", minute: "2-digit", timeZone: branch.timezone });
      const hours = intervals.map((i) => `${time(i.start)}–${time(i.end)}`).join(locale === "zh" ? "、" : ", ");
      return { branch, today, open, hours, bookable };
    }),
  );

  return (
    <ul className={cn("grid grid-cols-1 gap-3", rows.length > 1 && "sm:grid-cols-2")}>
      {rows.map(({ branch, today, open, hours, bookable }) => (
        <li key={branch.id} className="flex">
          <Link
            href={`/book/${branch.slug}`}
            className="group flex w-full flex-col gap-3 rounded-3xl border bg-card p-4 shadow-xs transition-colors outline-none hover:border-primary/45 hover:shadow-md focus-visible:ring-3 focus-visible:ring-ring/50 sm:p-5"
          >
            <div className="flex items-start justify-between gap-2">
              <h2 className="min-w-0 font-display text-lg font-semibold tracking-tight">{localize(branch.name, locale)}</h2>
              {bookable && <BranchStatusBadge status={open ? "open" : "closed"} />}
            </div>
            <div className="flex-1 space-y-1.5 text-sm text-muted-foreground">
              {bookable && (
                <p className="flex items-start gap-1.5">
                  <Clock aria-hidden className="mt-0.5 size-4 shrink-0 text-brand" />
                  <span className="tabular-nums">{hours ? t("branches.todayHours", { hours }) : t("branches.closedToday")}</span>
                </p>
              )}
              {localize(branch.address, locale) && (
                <p className="flex items-start gap-1.5 wrap-anywhere">
                  <MapPin aria-hidden className="mt-0.5 size-4 shrink-0 text-brand" />
                  {localize(branch.address, locale)}
                </p>
              )}
              <div className="flex items-start gap-1.5">
                <CalendarClock aria-hidden className="mt-0.5 size-4 shrink-0 text-brand" />
                {bookable ? (
                  <Suspense fallback={<Skeleton aria-busy className="h-5 w-40" />}>
                    <NextTime branch={branch} today={today} />
                  </Suspense>
                ) : (
                  <p>{t("notReady.card")}</p>
                )}
              </div>
            </div>
            <span className="flex h-11 items-center justify-center gap-1 rounded-xl bg-brand-soft text-sm font-semibold text-brand transition-colors group-hover:bg-primary group-hover:text-primary-foreground">
              {bookable ? t("bookHere") : t("notReady.details")}
              <ChevronRight aria-hidden className="size-4" />
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

// ponytail: 从今天起一天一天问，最多 7 天（通常第一、二天就有）。门店很多时改成一次查出整周。
async function NextTime({ branch, today }: { branch: Branch; today: string }) {
  const [t, format, rules] = await Promise.all([getTranslations("Booking"), getFormatter(), getBookingRules(branch.id)]);
  const party = Math.min(Math.max(2, rules.minParty), rules.maxParty);
  const guests = t("guestCount", { count: party });
  for (let i = 0; i < 7; i++) {
    const [first] = await getBranchAvailability(branch.id, addDays(today, i), party);
    if (!first) continue;
    const day = i === 0 ? t("today") : i === 1 ? t("tomorrow") : format.dateTime(first, { weekday: "short", month: "short", day: "numeric", timeZone: branch.timezone });
    const time = format.dateTime(first, { hour: "numeric", minute: "2-digit", timeZone: branch.timezone });
    return <p className="font-medium text-foreground">{t("branches.next", { guests, when: `${day} ${time}` })}</p>;
  }
  return <p>{t("branches.none", { guests })}</p>;
}

export function BranchListSkeleton() {
  return (
    <div aria-busy className="grid gap-3 sm:grid-cols-2">
      <Skeleton className="h-52 w-full rounded-3xl" />
      <Skeleton className="h-52 w-full rounded-3xl" />
    </div>
  );
}
