import { Plus, Store } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { defaultTimeZone } from "@/i18n/formats";
import type { Locale } from "@/i18n/routing";
import { requireRole } from "@/modules/auth";
import { DashboardSkeleton, DashboardView } from "./_dashboard/dashboard-view";
import { getDashboard } from "./_dashboard/dashboard";
import { ExportMenu } from "./_dashboard/export-menu";
import { RangeFilter } from "./_dashboard/range-filter";
import { resolveRange, todayIn } from "./_dashboard/range";

// 总部经营看板（M5.2）：各店营业额、订座、翻台，经各模块自己的聚合查询在 app 层拼起来。
export default function HqPage({ searchParams }: PageProps<"/[locale]/hq">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Dashboard searchParams={searchParams} />
    </Suspense>
  );
}

async function Dashboard({ searchParams }: Pick<PageProps<"/[locale]/hq">, "searchParams">) {
  await requireRole("hq_admin"); // proxy 之外的第二道检查；getDashboard 里还有一道
  const sp = await searchParams;
  const [t, locale] = await Promise.all([getTranslations("Dashboard"), getLocale()]);
  // 「今天」按品牌基准时区算；每家门店再按自己的时区取这个日历日范围（ARCHITECTURE 第 30 节）。
  const now = new Date();
  const range = resolveRange({ range: sp.range, from: sp.from, to: sp.to }, todayIn(defaultTimeZone, now));
  const data = await getDashboard(range, locale as Locale, now);

  return (
    <div className="space-y-6">
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <>
            {data.branches.length > 0 && <ExportMenu range={{ preset: range.preset, from: range.from, to: range.to }} />}
            <Button variant="outline" nativeButton={false} render={<Link href="/hq/branches/new" />} className="h-9">
              <Plus aria-hidden />
              {t("newBranch")}
            </Button>
          </>
        }
      />
      <RangeFilter range={range} referenceTimeZone={defaultTimeZone} />
      {data.branches.length === 0 ? (
        <EmptyState
          icon={Store}
          title={t("noBranchesTitle")}
          description={t("noBranchesBody")}
          action={
            <Button nativeButton={false} render={<Link href="/hq/branches/new" />} className="h-9">
              <Plus aria-hidden />
              {t("newBranch")}
            </Button>
          }
        />
      ) : (
        <DashboardView data={data} />
      )}
    </div>
  );
}

function PageSkeleton() {
  return (
    <div aria-busy className="space-y-6">
      <div className="space-y-2 border-b pb-5">
        <Skeleton className="h-6 w-40" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      <Skeleton className="h-9 w-full max-w-md" />
      <DashboardSkeleton />
    </div>
  );
}
