import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { StaffAccounts } from "@/modules/auth/components";

export default async function HqStaffPage() {
  const t = await getTranslations("StaffAdmin");
  return (
    <div className="space-y-6">
      <PageHeader titleInBar title={t("title")} description={t("hqDescription")} />
      <Suspense fallback={<StaffSkeleton />}>
        <StaffAccounts />
      </Suspense>
    </div>
  );
}

function StaffSkeleton() {
  return (
    <div aria-busy className="divide-y overflow-hidden rounded-2xl border bg-card">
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
  );
}
