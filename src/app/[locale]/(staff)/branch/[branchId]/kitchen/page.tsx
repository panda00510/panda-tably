import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { localize } from "@/i18n/localized-text";
import { requireBranchAccess } from "@/modules/auth";
import { getBranch } from "@/modules/branches";
import { listKitchenTickets } from "@/modules/qr-ordering";
import { KitchenBoard, KitchenSkeleton } from "@/modules/qr-ordering/components";
import { markServedAction, undoServedAction } from "./actions";

export default function KitchenPage({ params }: PageProps<"/[locale]/branch/[branchId]/kitchen">) {
  return (
    <Suspense fallback={<KitchenSkeleton />}>
      <Kitchen params={params} />
    </Suspense>
  );
}

// 出单列表：厨房 / 吧台看的待出菜单。本店所有员工都能看、能标记已出。
async function Kitchen({ params }: Pick<PageProps<"/[locale]/branch/[branchId]/kitchen">, "params">) {
  const id = Number((await params).branchId);
  if (!Number.isSafeInteger(id) || id <= 0) notFound();

  await requireBranchAccess(id); // proxy 之外的第二道检查
  const branch = await getBranch(id);
  if (!branch) notFound();

  const [t, locale, initial] = await Promise.all([getTranslations("Kitchen"), getLocale(), listKitchenTickets(id)]);

  return (
    <div className="space-y-6">
      <PageHeader title={t("title")} description={t("description", { branch: localize(branch.name, locale) })} />
      <KitchenBoard
        initial={initial}
        pollUrl={`/api/branch/${id}/kitchen`}
        actions={{ markServed: markServedAction.bind(null, id), undo: undoServedAction.bind(null, id) }}
      />
    </div>
  );
}
