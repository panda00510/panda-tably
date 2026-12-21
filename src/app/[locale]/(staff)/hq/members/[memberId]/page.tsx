import { ChevronLeft } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { defaultTimeZone } from "@/i18n/formats";
import { Link } from "@/i18n/navigation";
import { localize } from "@/i18n/localized-text";
import { requireRole } from "@/modules/auth";
import { listBranches } from "@/modules/branches";
import { getMember } from "@/modules/members";
import { MemberDetail } from "@/modules/members/components";
import { AnonymiseMember } from "@/modules/privacy/components";
import { getMemberHistory, HISTORY_LIMIT } from "@/modules/reservation";

export default function MemberPage({ params }: PageProps<"/[locale]/hq/members/[memberId]">) {
  return (
    <Suspense fallback={<MemberSkeleton />}>
      <Member params={params} />
    </Suspense>
  );
}

// 会员详情：完整手机号 + 跨店预订记录。只有总部管理员能看；号码不进地址、不写日志。
async function Member({ params }: Pick<PageProps<"/[locale]/hq/members/[memberId]">, "params">) {
  await requireRole("hq_admin"); // proxy 之外的第二道检查
  const raw = (await params).memberId;
  const id = /^\d{1,9}$/.test(raw) ? Number(raw) : 0;
  if (id <= 0) notFound();
  const member = await getMember(id);
  if (!member) notFound();

  const [t, locale, branches, history] = await Promise.all([
    getTranslations("Members"),
    getLocale(),
    listBranches({ includeInactive: true }),
    getMemberHistory(member.phone),
  ]);
  const branchById = new Map(branches.map((b) => [b.id, b]));

  return (
    <div className="space-y-6">
      <div>
        <Button variant="ghost" size="sm" nativeButton={false} render={<Link href="/hq/members" />} className="-ml-2 mb-2 text-muted-foreground">
          <ChevronLeft aria-hidden />
          {t("back")}
        </Button>
        <PageHeader
          title={member.anonymisedAt ? t("anonymisedMember") : member.name}
          description={t("detailDescription")}
          actions={member.anonymisedAt ? undefined : <AnonymiseMember memberId={member.id} />}
        />
      </div>
      <MemberDetail
        member={{
          name: member.name,
          phone: member.phone,
          anonymisedAt: member.anonymisedAt,
          locale: member.locale,
          firstSeenAt: member.firstSeenAt,
          lastSeenAt: member.lastSeenAt,
          stats: history.stats,
          hasMore: history.hasMore,
          paidCents: history.paidCents,
          historyLimit: HISTORY_LIMIT,
          visits: history.visits.map((v) => {
            const b = branchById.get(v.branchId);
            return {
              id: v.id,
              branchName: b ? localize(b.name, locale) : t("branchFallback", { id: v.branchId }),
              timeZone: b?.timezone ?? defaultTimeZone,
              startAt: v.startAt,
              partySize: v.partySize,
              status: v.status,
              paidCents: v.paidCents,
            };
          }),
        }}
      />
    </div>
  );
}

function MemberSkeleton() {
  return (
    <div aria-busy className="space-y-6">
      <div className="space-y-2 border-b pb-5">
        <Skeleton className="h-6 w-40" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      <Skeleton className="h-5 w-72 max-w-full" />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-20 rounded-xl" />
        ))}
      </div>
      <Skeleton className="h-64 rounded-xl" />
    </div>
  );
}
