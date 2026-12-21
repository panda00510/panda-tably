import { getLocale } from "next-intl/server";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { localize } from "@/i18n/localized-text";
import { zonedParts } from "@/lib/time";
import { getActiveBranchBySlug, listBranches } from "@/modules/branches";
import { getBookingRules } from "@/modules/reservation";
import { BookingFlow } from "@/modules/reservation/components";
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

  const [rules, branches, locale] = await Promise.all([getBookingRules(branch.id), listBranches(), getLocale()]);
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
      submit={submitBookingAction}
    />
  );
}

// 形状对应真实内容：标题、人数、日期条、时段格，加载完不跳动。
function BookingSkeleton() {
  return (
    <div aria-busy className="space-y-8">
      <div className="space-y-2">
        <Skeleton className="h-8 w-64 max-w-full" />
        <Skeleton className="h-5 w-48" />
      </div>
      <Skeleton className="h-14 w-full rounded-2xl" />
      <div className="flex gap-2 overflow-hidden">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-20 w-16 shrink-0 rounded-2xl" />
        ))}
      </div>
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
        {Array.from({ length: 9 }, (_, i) => (
          <Skeleton key={i} className="h-12 rounded-xl" />
        ))}
      </div>
    </div>
  );
}
