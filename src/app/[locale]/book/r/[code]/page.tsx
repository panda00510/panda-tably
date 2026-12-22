import { getLocale, getTranslations } from "next-intl/server";
import type { Metadata } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { localize } from "@/i18n/localized-text";
import { clientIp } from "@/lib/client-ip";
import { zonedParts } from "@/lib/time";
import { getActiveBranchBySlug } from "@/modules/branches";
import { canSendWhatsApp } from "@/modules/notifications";
import { checkPublicLookup, getBookingRules, getReservationByPublicCode, isPublicCode } from "@/modules/reservation";
import { BookingSuccess } from "@/modules/reservation/components";
import { cancelBookingAction, changeBookingAction, changeSlotsAction } from "./actions";

// 订座确认页：编号不可猜，页面不进搜索引擎；刷新、以后从 WhatsApp 链接点进来都是它。
export const metadata: Metadata = { robots: { index: false, follow: false } };

export default function ReservationConfirmationPage({ params }: PageProps<"/[locale]/book/r/[code]">) {
  return (
    <Suspense fallback={<ConfirmationSkeleton />}>
      <Confirmation params={params} />
    </Suspense>
  );
}

async function Confirmation({ params }: Pick<PageProps<"/[locale]/book/r/[code]">, "params">) {
  const { code } = await params;
  await connection();
  if (!isPublicCode(code)) notFound(); // 格式不对不查库
  // 按 IP 限流（防枚举；编号本身 90 位随机，猜中不现实，这是第二道闸）。取不到 IP 就不按 IP 限。
  if (!checkPublicLookup(clientIp(await headers())).ok) {
    const t = await getTranslations("Booking");
    return (
      <div role="alert" className="mx-auto max-w-md space-y-2 pt-10 text-center">
        <h1 className="text-xl font-semibold">{t("lookupLimited.title")}</h1>
        <p className="text-muted-foreground">{t("lookupLimited.body")}</p>
      </div>
    );
  }
  const found = await getReservationByPublicCode(code);
  if (!found) notFound(); // 不存在和格式不对对外没有区别

  const { branch } = found;
  // 门店暂停接单时还能取消，但不能改时间。
  const [locale, active] = await Promise.all([getLocale(), getActiveBranchBySlug(branch.slug)]);
  const rules = active ? await getBookingRules(active.id) : null;
  const now = new Date();
  return (
    <BookingSuccess
      code={code}
      status={found.status}
      branch={{ slug: branch.slug, name: localize(branch.name, locale), address: localize(branch.address, locale), phone: branch.phone, timeZone: branch.timeZone }}
      reservation={{ startAt: found.startAt.toISOString(), endAt: found.endAt.toISOString(), partySize: found.partySize, guestName: found.guestName, note: found.note }}
      upcoming={found.startAt > now}
      changesLeft={found.changesLeft}
      today={zonedParts(now, branch.timeZone).date}
      maxDaysAhead={rules?.maxDaysAhead ?? null}
      notifies={{ confirmed: canSendWhatsApp("reservation_confirmed"), rescheduled: canSendWhatsApp("reservation_rescheduled") }}
      actions={{ cancel: cancelBookingAction.bind(null, code), change: changeBookingAction.bind(null, code), slots: changeSlotsAction.bind(null, code) }}
    />
  );
}

// 形状对应预订票：图标 + 标题、票面、门店信息。
function ConfirmationSkeleton() {
  return (
    <div aria-busy className="mx-auto max-w-md space-y-6 pt-2">
      <div className="flex flex-col items-center gap-3">
        <Skeleton className="size-14 rounded-full" />
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-5 w-56 max-w-full" />
      </div>
      <Skeleton className="h-72 w-full rounded-3xl" />
      <Skeleton className="h-5 w-3/4" />
    </div>
  );
}
