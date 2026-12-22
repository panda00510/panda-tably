import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { localize } from "@/i18n/localized-text";
import { requireBranchAccess, requireRole } from "@/modules/auth";
import { DEFAULT_TAX_RULES, listTaxRules } from "@/modules/billing";
import { TaxRulesForm } from "@/modules/billing/components";
import { getBranch, getSetupState } from "@/modules/branches";
import { saveTaxRulesAction } from "./actions";

export default function TaxRulesPage({ params }: PageProps<"/[locale]/branch/[branchId]/settings/tax">) {
  return (
    <Suspense fallback={<TaxSkeleton />}>
      <TaxRules params={params} />
    </Suspense>
  );
}

async function TaxRules({ params }: Pick<PageProps<"/[locale]/branch/[branchId]/settings/tax">, "params">) {
  const id = Number((await params).branchId);
  if (!Number.isSafeInteger(id) || id <= 0) notFound();
  await requireBranchAccess(id); // proxy 之外的第二道检查
  await requireRole("branch_manager");

  const [branch, rules, setup, t, locale] = await Promise.all([
    getBranch(id),
    listTaxRules(id),
    getSetupState(id),
    getTranslations("TaxRules"),
    getLocale(),
  ]);
  if (!branch) notFound();

  return (
    <div className="space-y-6">
      <PageHeader titleInBar title={t("title")} description={t("description", { branch: localize(branch.name, locale) })} />
      {/* 保存后页面数据刷新，key 变化让表单按新数据重新挂载。 */}
      <TaxRulesForm key={JSON.stringify(rules)} initial={rules} defaults={DEFAULT_TAX_RULES} reviewed={setup.taxReviewedAt !== null} action={saveTaxRulesAction.bind(null, id)} />
    </div>
  );
}

function TaxSkeleton() {
  return (
    <div aria-busy className="space-y-6">
      <div className="space-y-2 border-b pb-5">
        <Skeleton className="h-7 w-40" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      <Skeleton className="h-48 w-full rounded-xl" />
      <Skeleton className="h-32 w-full rounded-xl" />
    </div>
  );
}
