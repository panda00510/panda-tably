import { BarChart3 } from "lucide-react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/empty-state";
import { CLOSING_GRACE_HOURS } from "@/modules/branches";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { BranchTable } from "./branch-table";
import { buildSeries } from "./branch-series";
import type { Dashboard } from "./compose";
import { DishSales } from "./dish-sales";
import { KpiTiles } from "./kpi-tiles";
import { TrendChart } from "./trend-chart";

/** 这个范围内有没有任何经营数据（营业额 / 订座 / 开台都没有就是空）。 */
export const isEmptyDashboard = ({ total }: Dashboard) => total.paidBills === 0 && total.bookings === 0 && total.sessions === 0;

export function DashboardView({ data }: { data: Dashboard }) {
  const t = useTranslations("Dashboard");
  if (isEmptyDashboard(data)) {
    return (
      <EmptyState
        icon={BarChart3}
        title={t("emptyTitle")}
        description={t("emptyBody")}
        action={
          <Button variant="outline" className="h-9" nativeButton={false} render={<Link href="/hq/branches" />}>
            {t("emptyAction")}
          </Button>
        }
      />
    );
  }

  return (
    <div className="space-y-6">
      <KpiTiles total={data.total} />
      <TrendChart daily={data.daily} series={data.branches.length > 1 ? buildSeries(data.branches.map((b) => b.branch), data.branchDaily) : []} />
      <BranchTable rows={data.branches} total={data.total} />
      <DishSales dishes={data.dishes} />
      <details className="rounded-2xl border bg-card px-5 py-3.5 text-sm shadow-xs">
        <summary className="cursor-pointer font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50">{t("notes.title")}</summary>
        <ul className="mt-3 list-disc space-y-1.5 pl-5 text-muted-foreground">
          {(["timeZone", "revenue", "bookings", "noShow", "turnover", "spend"] as const).map((k) => (
            <li key={k}>{t(`notes.${k}`, { hours: CLOSING_GRACE_HOURS })}</li>
          ))}
        </ul>
      </details>
    </div>
  );
}

export function DashboardSkeleton() {
  return (
    <div aria-busy className="space-y-6">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Skeleton className="col-span-2 h-32 rounded-xl" />
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-24 rounded-xl" />
        ))}
      </div>
      <Skeleton className="h-80 rounded-xl" />
      <Skeleton className="h-48 rounded-xl" />
    </div>
  );
}
