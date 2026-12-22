import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { PageHeader } from "@/components/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import { textInput } from "@/lib/input";
import { requireRole } from "@/modules/auth";
import { listMembers, maskPhone } from "@/modules/members";
import { MemberList, MemberPagination, MemberSearch } from "@/modules/members/components";
import { getReservationStatsByPhones } from "@/modules/reservation";

const SEARCH = textInput().trim().max(60).catch("");
const PAGE = z.coerce.number().int().min(1).max(100_000).catch(1);

export default function MembersPage({ searchParams }: PageProps<"/[locale]/hq/members">) {
  return (
    <Suspense fallback={<MembersSkeleton />}>
      <Members searchParams={searchParams} />
    </Suspense>
  );
}

// 跨店会员：按手机号合并，所有门店的订座都算在同一个人头上。只有总部管理员能看（手机号是个人信息）。
async function Members({ searchParams }: Pick<PageProps<"/[locale]/hq/members">, "searchParams">) {
  await requireRole("hq_admin"); // proxy 之外的第二道检查
  const sp = await searchParams;
  const query = SEARCH.parse(sp.q); // 数组、超长、乱写的值都当作没传 / 截成空
  const page = PAGE.parse(sp.page);
  const t = await getTranslations("Members");

  return (
    <div className="space-y-6">
      <PageHeader titleInBar title={t("title")} description={t("description")} />
      <MemberSearch action="/hq/members" query={query} />
      <Suspense key={`${query}|${page}`} fallback={<ListSkeleton />}>
        <Results query={query} page={page} />
      </Suspense>
    </div>
  );
}

async function Results({ query, page }: { query: string; page: number }) {
  const t = await getTranslations("Members");
  const result = await listMembers({ query, page });
  // 统计一次查完这一页的所有号码（GROUP BY），不是每行一次查询。
  const stats = await getReservationStatsByPhones(result.rows.map((m) => m.phone));
  const rows = result.rows.map((m) => {
    const s = stats.get(m.phone);
    return {
      id: m.id,
      name: m.name,
      maskedPhone: maskPhone(m.phone),
      anonymised: m.anonymisedAt !== null,
      bookings: s?.bookings ?? 0,
      arrivals: s?.arrivals ?? 0,
      noShows: s?.noShows ?? 0,
      lastVisitAt: s?.lastVisitAt ?? null,
    };
  });

  return (
    <div className="space-y-4">
      {result.total > 0 && (
        <p className="text-sm text-muted-foreground">{query ? t("totalMatching", { count: result.total, query }) : t("total", { count: result.total })}</p>
      )}
      <MemberList rows={rows} query={query} />
      <MemberPagination basePath="/hq/members" query={query} page={result.page} pageCount={result.pageCount} />
    </div>
  );
}

function ListSkeleton() {
  return (
    <div aria-busy className="space-y-4">
      <Skeleton className="h-4 w-28" />
      <div className="divide-y rounded-2xl border bg-card">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="flex items-center gap-3 px-5 py-3">
            <Skeleton className="size-9 rounded-full" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-4 w-40 max-w-full" />
              <Skeleton className="h-4 w-28" />
            </div>
            <Skeleton className="hidden h-4 w-40 sm:block" />
          </div>
        ))}
      </div>
    </div>
  );
}

function MembersSkeleton() {
  return (
    <div aria-busy className="space-y-6">
      <div className="space-y-2 border-b pb-5">
        <Skeleton className="h-6 w-32" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      <Skeleton className="h-9 w-full max-w-md" />
      <ListSkeleton />
    </div>
  );
}
