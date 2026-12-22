import { Phone, Store } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { EmptyState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { localize } from "@/i18n/localized-text";
import { Link } from "@/i18n/navigation";
import { zonedParts } from "@/lib/time";
import { getActiveBranchBySlug, listBranches } from "@/modules/branches";
import { canSendWhatsApp } from "@/modules/notifications";
import { getBookingRules } from "@/modules/reservation";
import { BookingFlow } from "@/modules/reservation/components";
import { isBookable } from "../_components/bookable";
import { submitBookingAction } from "./actions";

export default function BookBranchPage({ params }: PageProps<"/[locale]/book/[slug]">) {
  return (
    <Suspense fallback={<BookingSkeleton />}>
      <Booking params={params} />
    </Suspense>
  );
}

async function Booking({ params }: Pick<PageProps<"/[locale]/book/[slug]">, "params">) {
  const { slug } = await params;
  await connection();
  const branch = await getActiveBranchBySlug(slug);
  if (!branch) notFound(); // 不存在或已停业：对外都是 404

  const [rules, branches, locale, bookable] = await Promise.all([getBookingRules(branch.id), listBranches(), getLocale(), isBookable(branch)]);
  if (!bookable) {
    const t = await getTranslations("Booking.notReady");
    return (
      <EmptyState
        icon={Store}
        title={t("title", { branch: localize(branch.name, locale) })}
        description={branch.phone ? t("bodyWithPhone", { phone: branch.phone }) : t("body")}
        action={
          <div className="flex flex-wrap justify-center gap-2">
            {branch.phone && (
              <Button className="h-11" nativeButton={false} render={<a href={`tel:${branch.phone.replaceAll(" ", "")}`} />}>
                <Phone aria-hidden />
                {t("call")}
              </Button>
            )}
            {branches.length > 1 && (
              <Button variant="outline" className="h-11" nativeButton={false} render={<Link href="/book" />}>
                {t("others")}
              </Button>
            )}
          </div>
        }
      />
    );
  }
  return (
    <BookingFlow
      branch={{
        slug: branch.slug,
        name: localize(branch.name, locale),
        address: localize(branch.address, locale),
        phone: branch.phone,
        timeZone: branch.timezone,
      }}
      limits={{ minParty: rules.minParty, maxParty: rules.maxParty, maxDaysAhead: rules.maxDaysAhead }}
      today={zonedParts(new Date(), branch.timezone).date}
      canChangeBranch={branches.length > 1}
      notifiesGuest={canSendWhatsApp("reservation_confirmed")}
      submit={submitBookingAction}
    />
  );
}

// 形状对应真实内容：标题、人数和日期、时段格，加载完不跳动。
function BookingSkeleton() {
  return (
    <div aria-busy className="space-y-4">
      <div className="space-y-2">
        <Skeleton className="h-8 w-64 max-w-full" />
        <Skeleton className="h-5 w-48" />
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Skeleton className="h-72 rounded-3xl" />
        <Skeleton className="h-72 rounded-3xl" />
      </div>
    </div>
  );
}
