import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { BranchStatusBadge } from "@/components/branch-status-badge";
import { PageHeader } from "@/components/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { localize } from "@/i18n/localized-text";
import { hasRole, requireBranchAccess } from "@/modules/auth";
import { getBranch, isBranchOpenAt } from "@/modules/branches";
import { FloorSkeleton } from "@/modules/branch-tables/components";
import { getBookingRules, getStaffFloor } from "@/modules/reservation";
import { BranchFloor } from "./branch-floor";
import { clearSessionAction, closeSessionAction, extendSessionAction, loadBillAction, moveSessionAction, openTableAction, payBillAction, seatReservationAction } from "./actions";

export default function BranchPage({ params }: PageProps<"/[locale]/branch/[branchId]">) {
  return (
    <Suspense fallback={<BranchSkeleton />}>
      <Branch params={params} />
    </Suspense>
  );
}

// 分店工作台 = 桌态看板。所有本店员工都能看、都能开台 / 关台 / 清台。
async function Branch({ params }: Pick<PageProps<"/[locale]/branch/[branchId]">, "params">) {
  const id = Number((await params).branchId);
  if (!Number.isSafeInteger(id) || id <= 0) notFound();

  const staff = await requireBranchAccess(id); // proxy 之外的第二道检查
  const branch = await getBranch(id);
  if (!branch) notFound();

  const [t, locale, floor, rules, open] = await Promise.all([
    getTranslations("BranchOverview"),
    getLocale(),
    getStaffFloor(id),
    getBookingRules(id),
    isBranchOpenAt(branch, new Date()),
  ]);
  const status = !branch.isActive ? "paused" : open ? "open" : "closed";

  return (
    <div className="space-y-6">
      <PageHeader title={localize(branch.name, locale)} description={t("description")} actions={<BranchStatusBadge status={status} />} />
      <BranchFloor
        initial={floor}
        pollUrl={`/api/branch/${id}/floor`}
        defaultDurationMinutes={rules.durationMinutes}
        setupHref={hasRole(staff, "branch_manager") ? `/branch/${id}/settings/tables` : undefined}
        canCloseUnpaid={hasRole(staff, "branch_manager")}
        billActions={{ load: loadBillAction.bind(null, id), pay: payBillAction.bind(null, id) }}
        actions={{
          open: openTableAction.bind(null, id),
          seat: seatReservationAction.bind(null, id),
          move: moveSessionAction.bind(null, id),
          close: closeSessionAction.bind(null, id),
          extend: extendSessionAction.bind(null, id),
          clear: clearSessionAction.bind(null, id),
        }}
      />
    </div>
  );
}

function BranchSkeleton() {
  return (
    <div aria-busy className="space-y-6">
      <div className="space-y-2 border-b pb-5">
        <Skeleton className="h-7 w-56" />
        <Skeleton className="h-4 w-72 max-w-full" />
      </div>
      <FloorSkeleton />
    </div>
  );
}
