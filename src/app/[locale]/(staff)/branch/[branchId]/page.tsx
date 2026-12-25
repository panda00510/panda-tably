import { getLocale } from "next-intl/server";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { BranchStatusBadge } from "@/components/branch-status-badge";
import { BranchTimeZone } from "@/components/branch-time-zone";
import { Skeleton } from "@/components/ui/skeleton";
import { localize } from "@/i18n/localized-text";
import { hasRole, requireBranchAccess } from "@/modules/auth";
import { getBranch, isBranchOpenAt } from "@/modules/branches";
import { FloorSkeleton } from "@/modules/branch-tables/components";
import { SetupBanner } from "@/modules/branches/components";
import { getBookingRules, getStaffFloor } from "@/modules/reservation";
import { dismissSetupAction } from "../../_setup/actions";
import { loadChecklist } from "../../_setup/load";
import { BranchFloor } from "./branch-floor";
import {
  cancelDishAction,
  clearSessionAction,
  closeSessionAction,
  extendSessionAction,
  loadBillAction,
  loadStaffMenuAction,
  moveSessionAction,
  openTableAction,
  payBillAction,
  resolveRequestAction,
  seatReservationAction,
  submitStaffOrderAction,
} from "./actions";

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

  const [locale, floor, rules, open] = await Promise.all([
    getLocale(),
    getStaffFloor(id),
    getBookingRules(id),
    isBranchOpenAt(branch, new Date()),
  ]);
  const status = !branch.isActive ? "paused" : open ? "open" : "closed";
  // 开店清单：经理和总部在做完或收起之前看得到。
  const setup = hasRole(staff, "branch_manager") ? await loadChecklist(id, { admin: staff.role === "hq_admin" }) : null;

  return (
    <div className="space-y-3 lg:-mx-4 lg:-mt-4">
      {/* 这页要一屏看全场，标题只占一行，不用带说明的 PageHeader */}
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <h1 className="min-w-0 text-xl font-semibold tracking-tight [overflow-wrap:anywhere]">{localize(branch.name, locale)}</h1>
        <BranchStatusBadge status={status} />
      </header>
      {setup?.next && !setup.dismissed && (
        <SetupBanner progress={setup} nextHref={setup.hrefs[setup.next]} listHref={`/branch/${id}/settings/setup`} dismiss={dismissSetupAction.bind(null, id)} />
      )}
      <BranchTimeZone timeZone={branch.timezone}>
        <BranchFloor
          initial={floor}
          pollUrl={`/api/branch/${id}/floor`}
          defaultDurationMinutes={rules.durationMinutes}
          setupHref={hasRole(staff, "branch_manager") ? `/branch/${id}/settings/tables` : undefined}
          canCloseUnpaid={hasRole(staff, "branch_manager")}
          billActions={{ load: loadBillAction.bind(null, id), pay: payBillAction.bind(null, id), close: closeSessionAction.bind(null, id) }}
          ordersUrl={`/api/branch/${id}/orders`}
          orderActions={{ cancel: cancelDishAction.bind(null, id) }}
          addActions={{ menu: loadStaffMenuAction.bind(null, id), submit: submitStaffOrderAction.bind(null, id) }}
          actions={{
            open: openTableAction.bind(null, id),
            seat: seatReservationAction.bind(null, id),
            move: moveSessionAction.bind(null, id),
            close: closeSessionAction.bind(null, id),
            extend: extendSessionAction.bind(null, id),
            clear: clearSessionAction.bind(null, id),
            resolve: resolveRequestAction.bind(null, id),
          }}
        />
      </BranchTimeZone>
    </div>
  );
}

function BranchSkeleton() {
  return (
    <div aria-busy className="space-y-3 lg:-mx-4 lg:-mt-4">
      <Skeleton className="h-7 w-56" />
      <FloorSkeleton />
    </div>
  );
}
