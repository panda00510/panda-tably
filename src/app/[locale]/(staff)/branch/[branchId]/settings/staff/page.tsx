import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { localize } from "@/i18n/localized-text";
import { requireBranchAccess, requireRole } from "@/modules/auth";
import { StaffAccounts } from "@/modules/auth/components";
import { getBranch } from "@/modules/branches";

export default function BranchStaffPage({ params }: PageProps<"/[locale]/branch/[branchId]/settings/staff">) {
  return (
    <Suspense fallback={<StaffSkeleton />}>
      <BranchStaff params={params} />
    </Suspense>
  );
}

async function BranchStaff({ params }: Pick<PageProps<"/[locale]/branch/[branchId]/settings/staff">, "params">) {
  const id = Number((await params).branchId);
  if (!Number.isSafeInteger(id) || id <= 0) notFound();
  await requireBranchAccess(id); // proxy 之外的第二道检查
  await requireRole("branch_manager");

  const [branch, t, locale] = await Promise.all([getBranch(id), getTranslations("StaffAdmin"), getLocale()]);
  if (!branch) notFound();

  return (
    <div className="space-y-6">
      <PageHeader titleInBar title={t("title")} description={t("branchDescription", { branch: localize(branch.name, locale) })} />
      <StaffAccounts branchId={id} />
    </div>
  );
}

function StaffSkeleton() {
  return (
    <div aria-busy className="space-y-6">
      <div className="space-y-2 border-b pb-5">
        <Skeleton className="h-7 w-40" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      <div className="divide-y overflow-hidden rounded-2xl border bg-card">
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex items-center gap-3 px-5 py-3.5">
            <Skeleton className="size-10 rounded-full" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-4 w-56 max-w-full" />
            </div>
            <Skeleton className="h-6 w-20 rounded-full" />
          </div>
        ))}
      </div>
    </div>
  );
}
