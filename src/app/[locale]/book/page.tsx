import { ChevronRight, MapPin, Store } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { EmptyState } from "@/components/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { localize } from "@/i18n/localized-text";
import { listBranches } from "@/modules/branches";

export default function BookPage() {
  return (
    <Suspense fallback={<BranchesSkeleton />}>
      <Branches />
    </Suspense>
  );
}

async function Branches() {
  await connection(); // 门店列表是运行时数据，不在构建时预渲染
  const [branches, t, locale] = await Promise.all([listBranches(), getTranslations("Booking"), getLocale()]);
  // 只有一家在营业就直接进订座页（页面里对应地不再显示「换一家」）。
  if (branches.length === 1) redirect(`/book/${branches[0]!.slug}`);

  return (
    <div className="mx-auto max-w-2xl space-y-6 animate-fade-up">
      <div className="space-y-2">
        <h1 className="font-display text-3xl font-semibold tracking-tight sm:text-4xl">{t("title")}</h1>
        <p className="text-sm leading-relaxed text-muted-foreground sm:text-base">{t("choose")}</p>
      </div>
      {branches.length === 0 ? (
        <EmptyState icon={Store} title={t("noBranches.title")} description={t("noBranches.body")} />
      ) : (
        <ul className="space-y-3.5">
          {branches.map((b) => (
            <li key={b.id}>
              <Link
                href={`/book/${b.slug}`}
                className="group flex flex-col gap-3.5 rounded-3xl border bg-card p-4 shadow-xs transition-all duration-200 outline-none hover:-translate-y-0.5 hover:border-primary/45 hover:shadow-md focus-visible:ring-3 focus-visible:ring-ring/50 active:scale-[0.99] motion-reduce:transition-none motion-reduce:hover:translate-y-0 sm:flex-row sm:items-center sm:gap-4 sm:p-5"
              >
                <div className="flex min-w-0 flex-1 items-start gap-3.5">
                  <span
                    aria-hidden
                    className="flex size-12 shrink-0 items-center justify-center rounded-2xl border border-primary/15 bg-brand-soft text-brand transition-transform duration-200 group-hover:scale-105 motion-reduce:transition-none"
                  >
                    <Store className="size-5" />
                  </span>
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="font-display text-lg font-semibold tracking-tight">{localize(b.name, locale)}</p>
                    <p className="flex items-start gap-1.5 text-sm text-muted-foreground">
                      <MapPin aria-hidden className="mt-0.5 size-4 shrink-0 text-brand" />
                      <span className="line-clamp-2">{localize(b.address, locale)}</span>
                    </p>
                  </div>
                </div>
                <span className="flex h-11 w-full shrink-0 items-center justify-center gap-1 rounded-full bg-brand-soft px-4 text-sm font-semibold text-brand transition-colors group-hover:bg-primary group-hover:text-primary-foreground sm:h-10 sm:w-auto">
                  {t("bookHere")}
                  <ChevronRight aria-hidden className="size-4 transition-transform duration-200 group-hover:translate-x-0.5 motion-reduce:transition-none" />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function BranchesSkeleton() {
  return (
    <div aria-busy className="mx-auto max-w-xl space-y-6">
      <div className="space-y-2">
        <Skeleton className="h-9 w-48 rounded-xl" />
        <Skeleton className="h-5 w-40 rounded-lg" />
      </div>
      <Skeleton className="h-24 w-full rounded-2xl" />
      <Skeleton className="h-24 w-full rounded-2xl" />
    </div>
  );
}
