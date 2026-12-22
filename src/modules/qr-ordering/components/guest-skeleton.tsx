import { Skeleton } from "@/components/ui/skeleton";

/** 菜单加载骨架：窄页头、搜索和分类、几张菜品卡片，形状对应真实内容，加载完不跳动。 */
export function GuestSkeleton() {
  return (
    <div aria-busy className="mx-auto max-w-4xl px-4 pt-3">
      <div className="flex items-center justify-between gap-3">
        <div className="space-y-2">
          <Skeleton className="h-5 w-44" />
          <Skeleton className="h-4 w-36" />
        </div>
        <Skeleton className="h-11 w-32 rounded-xl" />
      </div>
      <Skeleton className="mt-3 h-11 w-full rounded-xl" />
      <div className="mt-2 flex gap-2 overflow-hidden">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-11 w-24 shrink-0 rounded-full" />
        ))}
      </div>
      <Skeleton className="mt-6 mb-3 h-6 w-28" />
      <div className="grid gap-3 md:grid-cols-2">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="rounded-2xl border bg-card p-3.5">
            <Skeleton className="h-5 w-3/4" />
            <Skeleton className="mt-2 h-4 w-full" />
            <div className="mt-3 flex items-center justify-between">
              <Skeleton className="h-5 w-16" />
              <Skeleton className="size-11 rounded-full" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
