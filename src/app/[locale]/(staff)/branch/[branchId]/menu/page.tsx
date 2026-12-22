import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { hasRole, requireBranchAccess } from "@/modules/auth";
import { getBranch } from "@/modules/branches";
import { getBranchMenu } from "@/modules/hq-menu";
import { BranchMenuBoard, type BranchMenuSection } from "@/modules/hq-menu/components";
import { setOnMenuAction, setSoldOutAction } from "./actions";

export default function BranchMenuPage({ params }: PageProps<"/[locale]/branch/[branchId]/menu">) {
  return (
    <Suspense fallback={<BranchMenuSkeleton />}>
      <BranchMenu params={params} />
    </Suspense>
  );
}

async function BranchMenu({ params }: Pick<PageProps<"/[locale]/branch/[branchId]/menu">, "params">) {
  const id = Number((await params).branchId);
  if (!Number.isSafeInteger(id) || id <= 0) notFound();
  const staff = await requireBranchAccess(id); // proxy 之外的第二道检查
  const [branch, menu, t] = await Promise.all([getBranch(id), getBranchMenu(id), getTranslations("BranchMenu")]);
  if (!branch) notFound();
  const canEditMenu = hasRole(staff, "branch_manager");

  const sections: BranchMenuSection[] = menu
    .filter((c) => c.items.length > 0)
    .map((c) => ({
      id: c.id,
      name: c.name,
      items: c.items.map((i) => ({
        id: i.id,
        name: i.name,
        imageUrl: i.imageUrl,
        effectivePriceCents: i.effectivePriceCents,
        hasBranchPrice: i.priceOverrideCents !== null,
        enabled: i.enabled,
        soldOut: i.soldOut,
        spiceLevel: i.spiceLevel,
        tags: i.tags,
        allergens: i.allergens,
      })),
    }));

  return (
    <div className="space-y-6">
      <PageHeader titleInBar title={t("title")} description={canEditMenu ? t("descriptionManager") : t("descriptionStaff")} />
      <BranchMenuBoard
        sections={sections}
        canEditMenu={canEditMenu}
        actions={{ setSoldOut: setSoldOutAction.bind(null, id), setOnMenu: setOnMenuAction.bind(null, id) }}
      />
    </div>
  );
}

function BranchMenuSkeleton() {
  return (
    <div aria-busy className="space-y-6">
      <div className="space-y-2 border-b pb-5">
        <Skeleton className="h-7 w-32" />
        <Skeleton className="h-4 w-96 max-w-full" />
      </div>
      <Skeleton className="h-11 w-80 max-w-full rounded-lg" />
      <div className="divide-y rounded-2xl border bg-card">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="flex items-center gap-3 px-5 py-3">
            <div className="flex-1 space-y-2">
              <Skeleton className="h-4 w-44" />
              <Skeleton className="h-4 w-16" />
            </div>
            <Skeleton className="h-6 w-11 rounded-full" />
          </div>
        ))}
      </div>
    </div>
  );
}
