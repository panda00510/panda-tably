import { ChevronRight } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { BranchStatusBadge } from "@/components/branch-status-badge";
import { Link } from "@/i18n/navigation";
import { cn } from "@/lib/utils";
import type { BranchMetrics, Metrics } from "./compose";

const NONE = "—";
const th = "px-3 py-3 text-right font-medium whitespace-nowrap";
const td = "px-3 py-3.5 text-right tabular-nums whitespace-nowrap";

/**
 * 分店对比：移动端展示免横滑卡片列表；平板与桌面展示固定首列的完整对比表，营业额列附占比进度条。
 */
export function BranchTable({ rows, total }: { rows: BranchMetrics[]; total: Metrics }) {
  const t = useTranslations("Dashboard");
  const format = useFormatter();
  const money = (c: number) => format.number(c / 100, "price");
  const pct = (r: number | null) => (r === null ? NONE : format.number(r, { style: "percent", maximumFractionDigits: 1 }));
  const zones = new Set(rows.map((r) => r.branch.timeZone));

  const cells = (m: Metrics, showShare = false) => {
    const share = showShare && total.revenueCents > 0 ? Math.min(100, Math.round((m.revenueCents / total.revenueCents) * 100)) : 0;
    return (
      <>
        <td className={td}>
          <div className="inline-flex flex-col items-end gap-1">
            <span className="font-medium">{money(m.revenueCents)}</span>
            {showShare && total.revenueCents > 0 && (
              <span aria-hidden className="block h-1 w-16 overflow-hidden rounded-full bg-muted">
                <span className="block h-full rounded-full bg-primary transition-all" style={{ width: `${share}%` }} />
              </span>
            )}
          </div>
        </td>
        <td className={td}>{format.number(m.covers)}</td>
        <td className={td}>{format.number(m.bookings)}</td>
        <td className={td}>{pct(m.noShowRate)}</td>
        <td className={td}>{m.cancelled > 0 ? `${format.number(m.cancelled)} (${pct(m.cancelRate)})` : "0"}</td>
        <td className={td}>{m.turnover === null ? NONE : format.number(m.turnover, { maximumFractionDigits: 2 })}</td>
        <td className={td}>{m.spendPerCoverCents === null ? NONE : money(m.spendPerCoverCents)}</td>
      </>
    );
  };
  const sticky = "sticky left-0 z-[1] bg-card px-4 py-3.5 text-left font-normal";

  return (
    <section aria-labelledby="branches-title" className="space-y-3">
      <h2 id="branches-title" className="text-sm font-semibold tracking-tight">{t("branches.title")}</h2>

      {/* 移动端：免横向滚动的分店经营卡片 */}
      <ul className="space-y-3 md:hidden">
        {rows.map(({ branch, metrics }) => {
          const share = total.revenueCents > 0 ? Math.min(100, Math.round((metrics.revenueCents / total.revenueCents) * 100)) : 0;
          return (
            <li key={branch.id}>
              <Link
                href={`/branch/${branch.id}`}
                className="block rounded-2xl border bg-card p-4 shadow-xs transition-all active:scale-[0.99]"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-base font-semibold tracking-tight break-words">{branch.name}</p>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                      {!branch.isActive && <BranchStatusBadge status="paused" />}
                      {zones.size > 1 && <span>{branch.timeZone}</span>}
                    </div>
                  </div>
                  <div className="flex items-center gap-1 text-right">
                    <span className="text-lg font-semibold text-brand tabular-nums">{money(metrics.revenueCents)}</span>
                    <ChevronRight aria-hidden className="size-4 text-muted-foreground" />
                  </div>
                </div>
                {rows.length > 1 && total.revenueCents > 0 && (
                  <div aria-hidden className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-muted">
                    <div className="h-full rounded-full bg-primary" style={{ width: `${share}%` }} />
                  </div>
                )}
                <dl className="mt-3 grid grid-cols-3 gap-2 border-t pt-3 text-xs">
                  <div>
                    <dt className="text-muted-foreground">{t("kpi.covers")}</dt>
                    <dd className="mt-0.5 font-semibold tabular-nums">{format.number(metrics.covers)}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{t("kpi.bookings")}</dt>
                    <dd className="mt-0.5 font-semibold tabular-nums">{format.number(metrics.bookings)}</dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">{t("kpi.turnover")}</dt>
                    <dd className="mt-0.5 font-semibold tabular-nums">{metrics.turnover === null ? NONE : format.number(metrics.turnover, { maximumFractionDigits: 2 })}</dd>
                  </div>
                </dl>
              </Link>
            </li>
          );
        })}
      </ul>

      {/* 平板/桌面端：高密度固定首列对比表 */}
      <div className="hidden overflow-x-auto rounded-2xl border bg-card shadow-xs md:block">
        <table className="w-full min-w-[56rem] text-sm">
          <thead className="bg-muted/35 text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="sticky left-0 z-[1] bg-muted/80 px-4 py-3 text-left font-medium backdrop-blur-xs">{t("branches.branch")}</th>
              <th scope="col" className={th}>{t("kpi.revenue")}</th>
              <th scope="col" className={th}>{t("kpi.covers")}</th>
              <th scope="col" className={th}>{t("kpi.bookings")}</th>
              <th scope="col" className={th}>{t("kpi.noShowRate")}</th>
              <th scope="col" className={th}>{t("kpi.cancelled")}</th>
              <th scope="col" className={th}>{t("kpi.turnover")}</th>
              <th scope="col" className={th}>{t("kpi.spendPerCover")}</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map(({ branch, metrics }) => (
              <tr key={branch.id} className={cn("group transition-colors hover:bg-muted/40", !branch.isActive && "text-muted-foreground")}>
                <th scope="row" className={sticky}>
                  <Link href={`/branch/${branch.id}`} className="-my-2 inline-flex max-w-56 items-center gap-1 py-2 font-semibold text-foreground transition-colors hover:text-brand">
                    <span className="truncate">{branch.name}</span>
                    <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-all group-hover:translate-x-0.5 group-hover:opacity-100 motion-reduce:transition-none" />
                  </Link>
                  <span className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
                    {!branch.isActive && <BranchStatusBadge status="paused" />}
                    {zones.size > 1 && <span>{branch.timeZone}</span>}
                  </span>
                </th>
                {cells(metrics, rows.length > 1)}
              </tr>
            ))}
          </tbody>
          {rows.length > 1 && (
            <tfoot className="border-t-2 bg-muted/30 font-semibold">
              <tr>
                <th scope="row" className={cn(sticky, "bg-muted/60 font-semibold")}>{t("branches.total")}</th>
                {cells(total, false)}
              </tr>
            </tfoot>
          )}
        </table>
      </div>
    </section>
  );
}
