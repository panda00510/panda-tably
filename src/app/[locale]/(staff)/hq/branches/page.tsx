import { ListChecks, Pencil, Plus, Store } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { BranchStatusBadge } from "@/components/branch-status-badge";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { localize } from "@/i18n/localized-text";
import { windowFor } from "@/lib/stats-window";
import { requireRole } from "@/modules/auth";
import { countActiveTablesByBranch } from "@/modules/branch-tables";
import { isBranchOpenAt, listBranches } from "@/modules/branches";
import { getBookingStatsByBranchDay } from "@/modules/reservation";
import { loadChecklists } from "../../_setup/load";
import { todayIn } from "../_dashboard/range";

export default async function BranchesPage() {
  const t = await getTranslations("HqOverview");
  return (
    <div className="space-y-6">
      <PageHeader
        titleInBar title={t("title")}
        description={t("description")}
        actions={
          <Button nativeButton={false} render={<Link href="/hq/branches/new" />} className="h-9">
            <Plus aria-hidden />
            {t("newBranch")}
          </Button>
        }
      />
      <Suspense fallback={<BranchListSkeleton />}>
        <BranchList />
      </Suspense>
    </div>
  );
}

async function BranchList() {
  await requireRole("hq_admin"); // proxy 之外的第二道检查
  const [t, locale, branches] = await Promise.all([
    getTranslations("HqOverview"),
    getLocale(),
    listBranches({ includeInactive: true }),
  ]);

  if (branches.length === 0) {
    return (
      <EmptyState
        icon={Store}
        title={t("emptyTitle")}
        description={t("emptyBody")}
        action={
          <Button nativeButton={false} render={<Link href="/hq/branches/new" />} className="h-9">
            <Plus aria-hidden />
            {t("newBranch")}
          </Button>
        }
      />
    );
  }

  const now = new Date();
  const [tables, checklists, bookings] = await Promise.all([
    countActiveTablesByBranch(),
    loadChecklists(
      branches.map((b) => b.id),
      { admin: true },
    ),
    // 「今天」按各店自己的时区。
    getBookingStatsByBranchDay(
      branches.map((b) => {
        const today = todayIn(b.timezone, now);
        return windowFor(b.id, b.timezone, today, today);
      }),
      now,
    ),
  ]);
  const rows = await Promise.all(
    branches.map(async (b) => ({
      branch: b,
      status: !b.isActive ? ("paused" as const) : (await isBranchOpenAt(b, now)) ? ("open" as const) : ("closed" as const),
      tables: tables.get(b.id) ?? 0,
      bookings: bookings.filter((x) => x.branchId === b.id).reduce((sum, x) => sum + x.bookings - x.cancelled, 0),
      checklist: checklists.get(b.id)!,
    })),
  );

  return (
    <ul className="divide-y overflow-hidden rounded-2xl border bg-card shadow-xs">
      {rows.map(({ branch, status, tables, bookings, checklist }) => {
        const address = localize(branch.address, locale);
        const name = localize(branch.name, locale);
        return (
          <li key={branch.id} className="group transition-colors hover:bg-muted/50 sm:flex sm:items-center sm:gap-x-2 sm:pr-3">
            {/* 整行点进门店工作台；清单和编辑是另外的链接（链接不能嵌套，所以并排放）。 */}
            <Link
              href={`/branch/${branch.id}`}
              className="flex min-w-0 items-start gap-3.5 px-4 pt-4 outline-none focus-visible:bg-muted/60 sm:flex-1 sm:items-center sm:py-4 sm:pr-0 sm:pl-5"
            >
              <span
                aria-hidden
                className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-primary/15 bg-brand-soft text-brand transition-transform group-hover:scale-105 motion-reduce:transition-none"
              >
                <Store className="size-4.5" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold tracking-tight [overflow-wrap:anywhere]">{name}</p>
                <p className="mt-0.5 text-sm text-muted-foreground [overflow-wrap:anywhere]">{address || t("noAddress")}</p>
                <p className="mt-0.5 text-sm text-muted-foreground tabular-nums">{t("glance", { tables, bookings })}</p>
              </div>
            </Link>
            {/* 手机：状态、开店进度、编辑固定在资料下面一行（左边和店名对齐）；≥sm 在右侧。 */}
            <div className="flex items-center gap-2 py-2 pr-2 pl-[4.375rem] sm:shrink-0 sm:p-0">
              <BranchStatusBadge status={status} />
              {checklist.next && (
                <Button
                  variant="outline"
                  className="h-9 rounded-lg tabular-nums"
                  nativeButton={false}
                  render={<Link href={`/branch/${branch.id}/settings/setup`} />}
                  aria-label={t("setupLabel", { branch: name, done: checklist.done, total: checklist.total })}
                >
                  <ListChecks aria-hidden />
                  {t("setup", { done: checklist.done, total: checklist.total })}
                </Button>
              )}
              <Button
                variant="ghost"
                size="icon"
                nativeButton={false}
                render={<Link href={`/hq/branches/${branch.id}`} />}
                className="ml-auto size-9 rounded-lg text-muted-foreground hover:bg-card hover:text-foreground sm:ml-0"
                aria-label={t("edit", { branch: name })}
                title={t("edit", { branch: name })}
              >
                <Pencil />
              </Button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function BranchListSkeleton() {
  return (
    <div aria-busy className="divide-y rounded-2xl border bg-card">
      {[0, 1].map((i) => (
        <div key={i} className="flex items-center gap-4 px-5 py-3.5">
          <div className="flex-1 space-y-2">
            <Skeleton className="h-4 w-48" />
            <Skeleton className="h-4 w-72 max-w-full" />
          </div>
          <Skeleton className="h-6 w-20 rounded-full" />
        </div>
      ))}
    </div>
  );
}
