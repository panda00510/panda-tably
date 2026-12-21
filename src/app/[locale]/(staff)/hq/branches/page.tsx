import { ChevronRight, Pencil, Plus, Store } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { BranchStatusBadge } from "@/components/branch-status-badge";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { localize } from "@/i18n/localized-text";
import { requireRole } from "@/modules/auth";
import { isBranchOpenAt, listBranches } from "@/modules/branches";

export default async function BranchesPage() {
  const t = await getTranslations("HqOverview");
  return (
    <div className="space-y-6">
      <PageHeader
        title={t("title")}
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
  const rows = await Promise.all(
    branches.map(async (b) => ({
      branch: b,
      status: !b.isActive ? ("paused" as const) : (await isBranchOpenAt(b, now)) ? ("open" as const) : ("closed" as const),
    })),
  );

  return (
    <ul className="divide-y overflow-hidden rounded-2xl border bg-card shadow-xs">
      {rows.map(({ branch, status }) => {
        const address = localize(branch.address, locale);
        return (
          <li key={branch.id} className="group flex items-center gap-1 pr-2 transition-colors hover:bg-muted/50 sm:pr-3">
            {/* 整行点进门店工作台；右边单独一个按钮编辑门店资料（链接不能嵌套，所以并排放）。 */}
            <Link
              href={`/branch/${branch.id}`}
              className="flex min-w-0 flex-1 items-center gap-3.5 py-4 pl-4 outline-none focus-visible:bg-muted/60 sm:pl-5"
            >
              <span
                aria-hidden
                className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-primary/15 bg-brand-soft text-brand transition-transform duration-200 group-hover:scale-105 motion-reduce:transition-none"
              >
                <Store className="size-4.5" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold tracking-tight [overflow-wrap:anywhere]">{localize(branch.name, locale)}</p>
                <p className="mt-0.5 text-sm text-muted-foreground [overflow-wrap:anywhere]">{address || t("noAddress")}</p>
              </div>
              <BranchStatusBadge status={status} />
              <ChevronRight aria-hidden className="size-4 shrink-0 text-muted-foreground transition-transform duration-150 group-hover:translate-x-0.5 motion-reduce:transition-none" />
            </Link>
            <Button
              variant="ghost"
              size="icon"
              nativeButton={false}
              render={<Link href={`/hq/branches/${branch.id}`} />}
              className="size-9 rounded-lg text-muted-foreground hover:bg-card hover:text-foreground"
              aria-label={t("edit", { branch: localize(branch.name, locale) })}
              title={t("edit", { branch: localize(branch.name, locale) })}
            >
              <Pencil />
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

function BranchListSkeleton() {
  return (
    <div aria-busy className="divide-y rounded-xl border bg-card">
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
