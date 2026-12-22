import { CalendarClock, Phone } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { EmptyState } from "@/components/empty-state";
import { cn } from "@/lib/utils";
import { AnonymisedBadge } from "./member-list";

export type VisitRow = {
  id: number;
  branchName: string;
  /** 门店所在时区：开始时间按门店本地时间显示。 */
  timeZone: string;
  startAt: Date;
  partySize: number;
  status: "confirmed" | "seated" | "completed" | "cancelled" | "no_show";
  /** 实收（分，已付账单合计）；没有已付账单（没入座、还没结账）为 null。 */
  paidCents: number | null;
};

export type MemberDetailData = {
  name: string;
  phone: string;
  /** 匿名化的时间（PDPA）；null = 正常会员。匿名化后不显示号码和语种，只留统计和预订记录。 */
  anonymisedAt: Date | null;
  locale: string;
  firstSeenAt: Date;
  lastSeenAt: Date;
  stats: { bookings: number; arrivals: number; noShows: number; cancelled: number; upcoming: number; branchesVisited: number; lastVisitAt: Date | null };
  visits: VisitRow[];
  hasMore: boolean;
  /** 列出的这些预订的实收合计（分）。 */
  paidCents: number;
  historyLimit: number;
};

// 类名必须写成完整字面量，Tailwind 才能扫描到。
const badgeClass: Record<VisitRow["status"], string> = {
  confirmed: "bg-status-reserved-soft text-status-reserved-foreground",
  seated: "bg-status-dining-soft text-status-dining-foreground",
  completed: "bg-muted text-muted-foreground",
  cancelled: "bg-muted text-muted-foreground",
  no_show: "bg-destructive/10 text-destructive",
};
const dotClass: Record<VisitRow["status"], string> = {
  confirmed: "bg-status-reserved",
  seated: "bg-status-dining",
  completed: "bg-status-free",
  cancelled: "bg-status-free",
  no_show: "bg-destructive",
};

export function MemberDetail({ member }: { member: MemberDetailData }) {
  const t = useTranslations("Members");
  const format = useFormatter();
  const locale = useLocale();
  const day = (d: Date) => format.dateTime(d, { day: "numeric", month: "short", year: "numeric" });
  const language = new Intl.DisplayNames(locale, { type: "language" }).of(member.locale) ?? member.locale;
  const { stats } = member;

  const cards: { label: string; value: string; warn?: boolean; hint?: string }[] = [
    { label: t("stats.bookings"), value: String(stats.bookings) },
    { label: t("stats.visits"), value: String(stats.arrivals), hint: stats.lastVisitAt ? t("stats.lastVisit", { date: day(stats.lastVisitAt) }) : undefined },
    { label: t("stats.noShows"), value: String(stats.noShows), warn: stats.noShows > 0 },
    { label: t("stats.cancelled"), value: String(stats.cancelled) },
    { label: t("stats.upcoming"), value: String(stats.upcoming) },
    { label: t("stats.branches"), value: String(stats.branchesVisited) },
  ];

  return (
    <div className="space-y-6">
      {member.anonymisedAt ? (
        <section aria-label={t("profile")} className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted-foreground">
          <AnonymisedBadge />
          <span>{t("anonymisedNote", { date: day(member.anonymisedAt) })}</span>
        </section>
      ) : (
        <section aria-label={t("profile")} className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-muted-foreground">
          <span className="inline-flex items-center gap-1.5 tabular-nums text-foreground">
            <Phone aria-hidden className="size-4 text-muted-foreground" />
            {member.phone}
          </span>
          <span>{t("language", { language })}</span>
          <span className="inline-flex items-center gap-1.5">
            <CalendarClock aria-hidden className="size-4" />
            {t("memberSince", { date: day(member.firstSeenAt) })} · {t("lastBooked", { date: day(member.lastSeenAt) })}
          </span>
        </section>
      )}

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        {cards.map((c) => (
          <div key={c.label} className="rounded-2xl border bg-card px-4 py-3">
            <dt className="text-xs font-medium text-muted-foreground">{c.label}</dt>
            <dd className={cn("mt-1 text-2xl font-semibold tracking-tight tabular-nums", c.warn && "text-destructive")}>{c.value}</dd>
            {c.hint && <dd className="mt-0.5 truncate text-xs text-muted-foreground">{c.hint}</dd>}
          </div>
        ))}
      </dl>

      <section aria-labelledby="member-history" className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-1">
          <h2 id="member-history" className="text-sm font-semibold">
            {t("history")}
          </h2>
          {member.visits.length > 0 && (
            <p className="text-sm text-muted-foreground">
              {t("paid")}: <span className="font-medium text-foreground tabular-nums">{format.number(member.paidCents / 100, "price")}</span>
              {member.hasMore && ` · ${t("paidPartial", { count: member.historyLimit })}`}
            </p>
          )}
        </div>

        {member.visits.length === 0 ? (
          <EmptyState icon={CalendarClock} title={t("historyEmptyTitle")} description={t("historyEmptyBody")} />
        ) : (
          <>
            <ul className="divide-y overflow-hidden rounded-2xl border bg-card">
              {member.visits.map((v) => (
                <li key={v.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_5rem_6rem_7rem] sm:px-5">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{v.branchName}</p>
                    <p className="text-sm text-muted-foreground">
                      {format.dateTime(v.startAt, { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: v.timeZone })}
                    </p>
                  </div>
                  <span className={cn("inline-flex h-6 items-center gap-1.5 justify-self-end rounded-full px-2.5 text-xs font-medium sm:col-start-4 sm:row-start-1", badgeClass[v.status])}>
                    <span aria-hidden className={cn("size-1.5 rounded-full", dotClass[v.status])} />
                    {t(`status.${v.status}`)}
                  </span>
                  {/* 手机宽度：人数和已点金额在第二行两端对齐；≥sm 变成表格的两列 */}
                  <div className="col-span-2 flex items-center justify-between text-sm sm:contents">
                    <span className="text-muted-foreground sm:col-start-2 sm:row-start-1">{t("party", { count: v.partySize })}</span>
                    <span title={t("paid")} className="tabular-nums sm:col-start-3 sm:row-start-1 sm:text-right">
                      {v.paidCents === null ? <span className="text-muted-foreground">—</span> : format.number(v.paidCents / 100, "price")}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
            {member.hasMore && <p className="text-sm text-muted-foreground">{t("historyMore", { count: member.historyLimit })}</p>}
            <p className="text-xs text-muted-foreground">{t("paidNote")}</p>
          </>
        )}
      </section>
    </div>
  );
}
