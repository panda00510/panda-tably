import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { localize } from "@/i18n/localized-text";
import { requireBranchAccess, requireRole } from "@/modules/auth";
import { CLOSING_GRACE_HOURS, getBranch, getWeeklyHours } from "@/modules/branches";
import { HoursEditor } from "@/modules/branches/components";
import { saveHoursAction } from "./actions";

export default function HoursPage({ params }: PageProps<"/[locale]/branch/[branchId]/settings/hours">) {
  return (
    <Suspense fallback={<HoursSkeleton />}>
      <Hours params={params} />
    </Suspense>
  );
}

async function Hours({ params }: Pick<PageProps<"/[locale]/branch/[branchId]/settings/hours">, "params">) {
  const id = Number((await params).branchId);
  if (!Number.isSafeInteger(id) || id <= 0) notFound();
  await requireBranchAccess(id); // proxy 之外的第二道检查
  await requireRole("branch_manager");

  const [branch, hours, t, locale] = await Promise.all([getBranch(id), getWeeklyHours(id), getTranslations("HoursEditor"), getLocale()]);
  if (!branch) notFound();

  return (
    <div className="space-y-6">
      <PageHeader titleInBar title={t("title")} description={t("description", { branch: localize(branch.name, locale), hours: CLOSING_GRACE_HOURS })} />
      <HoursEditor initial={hours} timeZone={branch.timezone} action={saveHoursAction.bind(null, id)} />
    </div>
  );
}

function HoursSkeleton() {
  return (
    <div aria-busy className="space-y-6">
      <div className="space-y-2 border-b pb-5">
        <Skeleton className="h-7 w-40" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      <Skeleton className="h-[30rem] w-full rounded-xl" />
    </div>
  );
}
