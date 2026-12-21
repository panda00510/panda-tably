import { Banknote, CalendarCheck2, CalendarX2, RefreshCw, UserMinus, Users, Wallet, type LucideIcon } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { Metrics } from "./compose";

function Tile({
  label,
  value,
  icon: Icon,
  children,
  className,
}: {
  label: string;
  value: ReactNode;
  icon: LucideIcon;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "group relative flex min-w-0 flex-col gap-1.5 overflow-hidden rounded-2xl border bg-card p-4 shadow-xs transition-all duration-200 hover:-translate-y-0.5 hover:border-primary/35 hover:shadow-md motion-reduce:transition-none motion-reduce:hover:translate-y-0",
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <p className="truncate text-xs font-medium text-muted-foreground sm:text-sm">{label}</p>
        <span
          aria-hidden
          className="flex size-8 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground transition-colors group-hover:bg-brand-soft group-hover:text-brand"
        >
          <Icon className="size-4" />
        </span>
      </div>
      <p className="truncate text-2xl font-semibold tracking-tight sm:text-3xl">{value}</p>
      {children && <div className="space-y-0.5 text-xs text-muted-foreground">{children}</div>}
    </div>
  );
}

const NONE = <span className="text-muted-foreground">—</span>;

/** 品牌合计的 KPI 区：顶部深班兰营收主横幅 + 下方 6 项核心指标 Bento 网格。 */
export function KpiTiles({ total }: { total: Metrics }) {
  const t = useTranslations("Dashboard");
  const format = useFormatter();
  const money = (cents: number) => format.number(cents / 100, "price");
  const percent = (r: number | null) => (r === null ? NONE : format.number(r, { style: "percent", maximumFractionDigits: 1 }));

  const resolved = total.arrivals + total.noShows;
  return (
    <div className="space-y-4">
      {/* 深色品牌营收主视觉横幅 */}
      <div className="relative overflow-hidden rounded-3xl bg-brand-banner p-5 text-primary-foreground shadow-lg sm:p-7">
        <div aria-hidden className="pointer-events-none absolute inset-0 bg-dot-grid-inverse opacity-45" />
        <div className="relative flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div className="min-w-0 space-y-2">
            <div className="inline-flex items-center gap-2 rounded-full bg-primary-foreground/15 px-3 py-1 text-xs font-medium backdrop-blur-xs">
              <Banknote aria-hidden className="size-3.5" />
              <span>{t("kpi.revenue")}</span>
            </div>
            <p className="truncate font-display text-4xl font-semibold tracking-tight sm:text-5xl lg:text-6xl">
              {money(total.revenueCents)}
            </p>
          </div>
          <div className="flex flex-wrap gap-2 text-xs">
            <span className="rounded-xl bg-primary-foreground/15 px-3 py-1.5 font-medium backdrop-blur-xs">
              {t("kpi.revenueBreakdown", { net: money(total.subtotalCents), bills: total.paidBills })}
            </span>
            {total.charges.map((c) => (
              <span key={c.name} className="rounded-xl bg-primary-foreground/15 px-3 py-1.5 font-medium backdrop-blur-xs tabular-nums">
                {c.name} {money(c.amountCents)}
              </span>
            ))}
          </div>
        </div>
      </div>

      {/* 其余 6 项指标：手机 2 列，平板/桌面 3 列 */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-3.5">
        <Tile label={t("kpi.covers")} value={format.number(total.covers)} icon={Users}>
          <p>{t("kpi.seatings", { count: total.sessions })}</p>
          {total.sessionsNoParty > 0 && <p>{t("kpi.noPartySize", { count: total.sessionsNoParty })}</p>}
        </Tile>
        <Tile label={t("kpi.bookings")} value={format.number(total.bookings)} icon={CalendarCheck2}>
          <p>{t("kpi.bookingsSplit", { arrived: total.arrivals, noShow: total.noShows })}</p>
        </Tile>
        <Tile label={t("kpi.noShowRate")} value={percent(total.noShowRate)} icon={UserMinus}>
          <p>{resolved > 0 ? t("kpi.noShowBasis", { noShows: total.noShows, resolved }) : t("kpi.noShowNone")}</p>
          {total.overdue > 0 && <p>{t("kpi.overdue", { count: total.overdue })}</p>}
        </Tile>
        <Tile label={t("kpi.cancelled")} value={format.number(total.cancelled)} icon={CalendarX2}>
          <p>{total.cancelRate === null ? t("kpi.noBookings") : t("kpi.cancelRate", { rate: format.number(total.cancelRate, { style: "percent", maximumFractionDigits: 1 }) })}</p>
        </Tile>
        <Tile label={t("kpi.turnover")} value={total.turnover === null ? NONE : format.number(total.turnover, { maximumFractionDigits: 2 })} icon={RefreshCw}>
          <p>{t("kpi.turnoverUnit")}</p>
        </Tile>
        <Tile label={t("kpi.spendPerCover")} value={total.spendPerCoverCents === null ? NONE : money(total.spendPerCoverCents)} icon={Wallet}>
          <p>
            {total.spendPerCoverCents !== null
              ? t("kpi.spendBasis")
              : total.settledNoParty > 0
                ? t("kpi.spendUnknown", { count: total.settledNoParty })
                : t("kpi.spendNone")}
          </p>
        </Tile>
      </div>
    </div>
  );
}
