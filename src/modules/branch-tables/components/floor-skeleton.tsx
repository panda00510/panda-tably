import { Skeleton } from "@/components/ui/skeleton";

/** 桌态看板加载中的占位：和真实桌卡同样的网格、同样的高度，加载完不跳动。 */
export function FloorSkeleton({ cards = 15 }: { cards?: number }) {
  return (
    <div aria-busy className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {[0, 1, 2, 3, 4].map((i) => (
          <Skeleton key={i} className="h-11 w-24 rounded-lg" />
        ))}
      </div>
      <Skeleton className="h-5 w-32" />
      <div className="grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-2">
        {Array.from({ length: cards }, (_, i) => (
          <Skeleton key={i} className="h-31 rounded-xl" />
        ))}
      </div>
    </div>
  );
}
