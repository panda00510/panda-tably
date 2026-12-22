import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { localize } from "@/i18n/localized-text";
import { requireBranchAccess, requireRole } from "@/modules/auth";
import { getBranch, getSetupState } from "@/modules/branches";
import { getBookingRules } from "@/modules/reservation";
import { BookingRulesForm } from "@/modules/reservation/components";
import { saveBookingRulesAction } from "./actions";

export default function BookingRulesPage({ params }: PageProps<"/[locale]/branch/[branchId]/settings/booking-rules">) {
  return (
    <Suspense fallback={<RulesSkeleton />}>
      <BookingRules params={params} />
    </Suspense>
  );
}

async function BookingRules({ params }: Pick<PageProps<"/[locale]/branch/[branchId]/settings/booking-rules">, "params">) {
  const id = Number((await params).branchId);
  if (!Number.isSafeInteger(id) || id <= 0) notFound();
  await requireBranchAccess(id); // proxy 之外的第二道检查
  await requireRole("branch_manager");

  const [branch, rules, setup, t, locale] = await Promise.all([
    getBranch(id),
    getBookingRules(id),
    getSetupState(id),
    getTranslations("BookingRules"),
    getLocale(),
  ]);
  if (!branch) notFound();

  return (
    <div className="space-y-6">
      <PageHeader titleInBar title={t("title")} description={t("description", { branch: localize(branch.name, locale) })} />
      {/* 保存后页面数据刷新，key 变化让表单按新数据重新挂载（Next 会保留已离开页面的状态）。 */}
      <BookingRulesForm key={JSON.stringify(rules)} initial={rules} reviewed={setup.rulesReviewedAt !== null} action={saveBookingRulesAction.bind(null, id)} />
    </div>
  );
}

function RulesSkeleton() {
  return (
    <div aria-busy className="space-y-6">
      <div className="space-y-2 border-b pb-5">
        <Skeleton className="h-7 w-40" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      <Skeleton className="h-40 w-full rounded-xl" />
      <Skeleton className="h-32 w-full rounded-xl" />
      <Skeleton className="h-32 w-full rounded-xl" />
    </div>
  );
}
