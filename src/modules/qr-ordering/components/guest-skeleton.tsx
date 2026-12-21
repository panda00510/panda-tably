import { Skeleton } from "@/components/ui/skeleton";

/** 菜单加载骨架：标题、分类标签、几张菜品卡片，形状对应真实内容，加载完不跳动。 */
export function GuestSkeleton() {
  return (
    <div aria-busy className="mx-auto max-w-4xl px-4 pt-6 sm:pt-10">
      <Skeleton className="h-8 w-56 max-w-full" />
      <Skeleton className="mt-3 h-5 w-44" />
      <div className="mt-6 flex gap-2 overflow-hidden">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-10 w-24 shrink-0 rounded-full" />
        ))}
      </div>
      <Skeleton className="mt-6 mb-3 h-6 w-28" />
      <div className="grid gap-3.5 md:grid-cols-2">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className="flex gap-3 rounded-2xl border bg-card p-3">
            <div className="flex-1 space-y-2">
              <Skeleton className="h-5 w-3/4" />
              <Skeleton className="h-4 w-full" />
              <Skeleton className="h-4 w-1/2" />
              <Skeleton className="mt-3 h-5 w-16" />
            </div>
            <Skeleton className="size-24 shrink-0 rounded-xl sm:size-28" />
          </div>
        ))}
      </div>
    </div>
  );
}
