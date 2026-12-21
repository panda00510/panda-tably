import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";
import { PageHeader } from "@/components/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { localize } from "@/i18n/localized-text";
import { zonedParts } from "@/lib/time";
import { requireBranchAccess } from "@/modules/auth";
import { getBranch } from "@/modules/branches";
import { listReservationsOnDate } from "@/modules/reservation";
import { ReservationBoard } from "@/modules/reservation/components";
import {
  cancelAction,
  changeTableAction,
  changeTimeAction,
  createReservationAction,
  noShowAction,
  seatAction,
  slotsForAction,
  slotsForNewAction,
  tablesForAction,
  updateDetailsAction,
} from "./actions";

export default function ReservationsPage({ params, searchParams }: PageProps<"/[locale]/branch/[branchId]/reservations">) {
  return (
    <Suspense fallback={<ReservationsSkeleton />}>
      <Reservations params={params} searchParams={searchParams} />
    </Suspense>
  );
}

// 预订管理：看某一天（默认门店本地的今天）的预订，入座、改时间、改桌、取消、标记未到店。本店所有员工都能操作。
async function Reservations({ params, searchParams }: Pick<PageProps<"/[locale]/branch/[branchId]/reservations">, "params" | "searchParams">) {
  const id = Number((await params).branchId);
  if (!Number.isSafeInteger(id) || id <= 0) notFound();

  await requireBranchAccess(id); // proxy 之外的第二道检查
  const branch = await getBranch(id);
  if (!branch) notFound();

  const now = new Date();
  const today = zonedParts(now, branch.timezone).date;
  const requested = z.iso.date().safeParse((await searchParams).date); // 数组、乱写的值都当作没传
  const date = requested.success ? requested.data : today;

  const [t, locale, rows] = await Promise.all([getTranslations("Reservations"), getLocale(), listReservationsOnDate(id, date)]);

  return (
    <div className="space-y-6">
      <PageHeader title={t("title")} description={t("description", { branch: localize(branch.name, locale) })} />
      <ReservationBoard
        date={date}
        today={today}
        now={now.getTime()}
        timeZone={branch.timezone}
        basePath={`/branch/${id}/reservations`}
        initial={rows}
        actions={{
          create: createReservationAction.bind(null, id),
          update: updateDetailsAction.bind(null, id),
          slotsForNew: slotsForNewAction.bind(null, id),
          seat: seatAction.bind(null, id),
          changeTime: changeTimeAction.bind(null, id),
          changeTable: changeTableAction.bind(null, id),
          cancel: cancelAction.bind(null, id),
          noShow: noShowAction.bind(null, id),
          slotsFor: slotsForAction.bind(null, id),
          tablesFor: tablesForAction.bind(null, id),
        }}
      />
    </div>
  );
}

function ReservationsSkeleton() {
  return (
    <div aria-busy className="space-y-6">
      <div className="space-y-2 border-b pb-5">
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-4 w-72 max-w-full" />
      </div>
      <Skeleton className="h-10 w-80 max-w-full" />
      <div className="space-y-3">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-24 w-full rounded-xl" />
        ))}
      </div>
    </div>
  );
}
