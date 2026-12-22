import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { dateInput } from "@/lib/input";
import { zonedParts } from "@/lib/time";
import { requireBranchAccess } from "@/modules/auth";
import { getBranch } from "@/modules/branches";
import { canSendWhatsApp } from "@/modules/notifications";
import { currentBusinessDate, getTimeline, getWaitlist, listReservationsOnDate } from "@/modules/reservation";
import { ReservationBoard } from "@/modules/reservation/components";
import {
  addWaitAction,
  cancelAction,
  changeTableAction,
  changeTimeAction,
  createReservationAction,
  leaveWaitAction,
  noShowAction,
  roomAction,
  seatAction,
  seatWaitAction,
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

// 订座管理：看某个营业日（默认今天）的预订（列表 / 时间轴）和门口的候位。本店所有员工都能操作。
async function Reservations({ params, searchParams }: Pick<PageProps<"/[locale]/branch/[branchId]/reservations">, "params" | "searchParams">) {
  const id = Number((await params).branchId);
  if (!Number.isSafeInteger(id) || id <= 0) notFound();

  await requireBranchAccess(id); // proxy 之外的第二道检查
  const branch = await getBranch(id);
  if (!branch) notFound();

  const now = new Date();
  const today = await currentBusinessDate(branch, now);
  const requested = dateInput.safeParse((await searchParams).date); // 数组、乱写的值都当作没传
  const date = requested.success ? requested.data : today;

  const [rows, timeline, waitlist] = await Promise.all([
    listReservationsOnDate(id, date),
    getTimeline(id, date, now),
    getWaitlist(id, now),
  ]);

  return (
    <div className="lg:-mx-4 lg:-mt-4">
      <ReservationBoard
        date={date}
        today={today}
        calendarToday={zonedParts(now, branch.timezone).date}
        now={now.getTime()}
        timeZone={branch.timezone}
        basePath={`/branch/${id}/reservations`}
        initial={rows}
        timeline={timeline!}
        initialWaitlist={waitlist}
        waitlistActions={{
          add: addWaitAction.bind(null, id),
          seat: seatWaitAction.bind(null, id),
          leave: leaveWaitAction.bind(null, id),
        }}
        notifies={{
          confirmed: canSendWhatsApp("reservation_confirmed"),
          rescheduled: canSendWhatsApp("reservation_rescheduled"),
          cancelled: canSendWhatsApp("reservation_cancelled"),
        }}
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
          room: roomAction.bind(null, id),
        }}
      />
    </div>
  );
}

function ReservationsSkeleton() {
  return (
    <div aria-busy className="space-y-3 lg:-mx-4 lg:-mt-4">
      <Skeleton className="h-12 w-96 max-w-full rounded-xl" />
      <Skeleton className="h-12 w-full rounded-xl" />
      <div className="space-y-3">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-24 w-full rounded-xl" />
        ))}
      </div>
    </div>
  );
}
