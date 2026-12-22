import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { localize } from "@/i18n/localized-text";
import { zonedParts } from "@/lib/time";
import { requireBranchAccess, requireRole } from "@/modules/auth";
import { getBranch, getWeeklyHours, listSpecialDates } from "@/modules/branches";
import { SpecialDatesEditor } from "@/modules/branches/components";
import { saveSpecialDatesAction } from "./actions";

export default function SpecialDatesPage({ params }: PageProps<"/[locale]/branch/[branchId]/settings/special-dates">) {
  return (
    <Suspense fallback={<SpecialDatesSkeleton />}>
      <SpecialDates params={params} />
    </Suspense>
  );
}

async function SpecialDates({ params }: Pick<PageProps<"/[locale]/branch/[branchId]/settings/special-dates">, "params">) {
  const id = Number((await params).branchId);
  if (!Number.isSafeInteger(id) || id <= 0) notFound();
  await requireBranchAccess(id); // proxy 之外的第二道检查
  await requireRole("branch_manager");

  const branch = await getBranch(id);
  if (!branch) notFound();
  const today = zonedParts(new Date(), branch.timezone).date; // 门店本地的今天
  const [entries, weekly, t, locale] = await Promise.all([
    listSpecialDates(id, { from: today }),
    getWeeklyHours(id),
    getTranslations("SpecialDates"),
    getLocale(),
  ]);

  return (
    <div className="space-y-6">
      <PageHeader titleInBar title={t("title")} description={t("description", { branch: localize(branch.name, locale) })} />
      {/* 保存后页面数据刷新，key 变化让编辑器按新数据重新挂载（Next 会保留已离开页面的状态）。 */}
      <SpecialDatesEditor
        key={JSON.stringify(entries)}
        initial={entries}
        weekly={weekly}
        today={today}
        timeZone={branch.timezone}
        action={saveSpecialDatesAction.bind(null, id)}
      />
    </div>
  );
}

function SpecialDatesSkeleton() {
  return (
    <div aria-busy className="space-y-6">
      <div className="space-y-2 border-b pb-5">
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-4 w-96 max-w-full" />
      </div>
      <Skeleton className="h-48 w-full rounded-xl" />
    </div>
  );
}
