import { ChevronRight, Users } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { EmptyState } from "@/components/empty-state";
import { Link } from "@/i18n/navigation";
import { cn } from "@/lib/utils";

export type MemberRow = {
  id: number;
  name: string;
  /** 已经遮住中间的号码（列表里不显示完整手机号）。 */
  maskedPhone: string;
  /** 已匿名化（PDPA）：显示「已匿名」徽章，不显示号码。 */
  anonymised: boolean;
  bookings: number;
  arrivals: number;
  noShows: number;
  lastVisitAt: Date | null;
};

// 列表的列：会员 | 预订 | 到店 | 未到店 | 最近到店 | 箭头。桌面和平板用表格式，手机宽度折成两行。
const GRID = "sm:grid sm:grid-cols-[minmax(0,2fr)_4.5rem_4.5rem_4.5rem_minmax(7rem,1fr)_1rem] sm:items-center sm:gap-4";

export function MemberList({ rows, query }: { rows: MemberRow[]; query: string }) {
  const t = useTranslations("Members");
  const format = useFormatter();

  if (rows.length === 0) {
    return query ? (
      <EmptyState icon={Users} title={t("noMatchTitle", { query })} description={t("noMatchBody")} />
    ) : (
      <EmptyState icon={Users} title={t("emptyTitle")} description={t("emptyBody")} />
    );
  }

  return (
    <div className="overflow-hidden rounded-2xl border bg-card shadow-xs">
      <div aria-hidden className={cn("hidden border-b bg-muted/35 px-5 py-2.5 text-xs font-medium text-muted-foreground", GRID)}>
        <span>{t("columns.member")}</span>
        <span className="text-right">{t("columns.bookings")}</span>
        <span className="text-right">{t("columns.visits")}</span>
        <span className="text-right">{t("columns.noShows")}</span>
        <span>{t("columns.lastVisit")}</span>
        <span />
      </div>
      <ul className="divide-y">
        {rows.map((m) => {
          const last = m.lastVisitAt ? format.dateTime(m.lastVisitAt, { day: "numeric", month: "short", year: "numeric" }) : t("noVisitsYet");
          return (
            <li key={m.id}>
              <Link href={`/hq/members/${m.id}`} className={cn("group block px-4 py-3.5 transition-colors outline-none hover:bg-muted/50 focus-visible:bg-muted/60 sm:px-5", GRID)}>
                <div className="flex min-w-0 items-center gap-3">
                  <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-full bg-brand-soft text-sm font-semibold text-brand ring-1 ring-primary/15">
                    {Array.from(m.name.trim())[0]?.toUpperCase() ?? "?"}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-2 text-sm font-semibold tracking-tight">
                      <span title={m.anonymised ? undefined : m.name} className="truncate">{m.anonymised ? t("anonymisedMember") : m.name}</span>
                      {m.anonymised && <AnonymisedBadge />}
                    </p>
                    <p className="truncate text-sm text-muted-foreground tabular-nums">{m.maskedPhone}</p>
                  </div>
                  <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground sm:hidden" />
                </div>
                {/* 手机宽度：三个数字压成一行 */}
                <p className="mt-1.5 pl-12 text-xs text-muted-foreground sm:hidden">
                  {t("compact", { bookings: m.bookings, visits: m.arrivals, noShows: m.noShows })}
                </p>
                <Metric value={m.bookings} />
                <Metric value={m.arrivals} />
                <Metric value={m.noShows} warn />
                {/* 放不下就换行：各系统字体宽度不同，定多宽的列都可能截掉年份。 */}
                <span data-last-visit className="hidden text-sm text-muted-foreground sm:block">{last}</span>
                <ChevronRight aria-hidden className="hidden size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none sm:block" />
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function AnonymisedBadge() {
  const t = useTranslations("Members");
  return <span className="inline-flex h-5 shrink-0 items-center rounded-full bg-muted px-2 text-xs font-medium text-muted-foreground">{t("anonymised")}</span>;
}

/** 数字列：未到店大于 0 时用警示色（颜色之外数字本身就在，不靠颜色传达）。 */
function Metric({ value, warn = false }: { value: number; warn?: boolean }) {
  return <span className={cn("hidden text-right text-sm tabular-nums sm:block", warn && value > 0 && "font-medium text-destructive")}>{value}</span>;
}
