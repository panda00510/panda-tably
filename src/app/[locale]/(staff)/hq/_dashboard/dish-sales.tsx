import { useFormatter, useTranslations } from "next-intl";
import type { DishRow } from "./compose";

const TOP = 10;

/** 菜品销量（M8.3）：按份数排，条长 = 和卖得最好那道比。超过 10 道的收在下面，点开看全部。 */
export function DishSales({ dishes }: { dishes: DishRow[] }) {
  const t = useTranslations("Dashboard.dishes");
  const format = useFormatter();
  const best = dishes[0]?.quantity ?? 0;

  const list = (rows: DishRow[], start: number) => (
    <ol start={start} className="divide-y">
      {rows.map((d, i) => (
        <li key={d.itemId} className="py-2.5 text-sm">
          <div className="flex items-baseline gap-3">
            <span aria-hidden className="w-5 shrink-0 text-right text-xs text-muted-foreground tabular-nums">
              {start + i}
            </span>
            <span className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">{d.name}</span>
            <span className="shrink-0 tabular-nums">{t("sold", { count: d.quantity })}</span>
            <span className="w-24 shrink-0 text-right text-muted-foreground tabular-nums">{format.number(d.revenueCents / 100, "price")}</span>
          </div>
          <div aria-hidden className="mt-1.5 ml-8 h-1.5 overflow-hidden rounded-full bg-muted">
            <div className="h-full rounded-full bg-primary" style={{ width: `${(d.quantity / best) * 100}%` }} />
          </div>
        </li>
      ))}
    </ol>
  );

  return (
    <section aria-labelledby="dishes-title" className="space-y-3">
      <div className="space-y-1">
        <h2 id="dishes-title" className="text-sm font-semibold tracking-tight">{t("title")}</h2>
        <p className="text-xs text-muted-foreground">{t("note")}</p>
      </div>
      <div className="rounded-2xl border bg-card px-4 py-1.5 shadow-xs sm:px-5">
        {dishes.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{t("empty")}</p>
        ) : (
          <>
            {list(dishes.slice(0, TOP), 1)}
            {dishes.length > TOP && (
              <details className="border-t">
                <summary className="flex min-h-11 cursor-pointer items-center justify-center text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
                  {t("more", { count: dishes.length - TOP })}
                </summary>
                {list(dishes.slice(TOP), TOP + 1)}
              </details>
            )}
          </>
        )}
      </div>
    </section>
  );
}
