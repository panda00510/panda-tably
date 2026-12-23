import { CalendarCheck, ChevronLeft, ChevronRight, Download, TriangleAlert } from "lucide-react";
import { getFormatter, getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { DateField } from "@/components/date-field";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { localize } from "@/i18n/localized-text";
import { Link } from "@/i18n/navigation";
import { addDays } from "@/lib/time";
import { cn } from "@/lib/utils";
import { requireBranchAccess, requireRole } from "@/modules/auth";
import { CLOSING_GRACE_HOURS } from "@/modules/branches";
import { correctPaymentMethodAction } from "./actions";
import { BillList, CashCount, PrintButton } from "./closing-client";
import { loadClosing } from "./load";

type Props = PageProps<"/[locale]/branch/[branchId]/closing">;

export default function ClosingPage(props: Props) {
  return (
    <Suspense fallback={<ClosingSkeleton />}>
      <Closing {...props} />
    </Suspense>
  );
}

// 日结（M8.3）：一个营业日收了多少钱、怎么收的、退了什么、哪些欠着钱关掉了。经理及以上。
// 打印时只剩内容（侧栏、顶栏本来就不打印），单列排版，A4 和 80mm 小票宽度都放得下。
async function Closing({ params, searchParams }: Props) {
  const id = Number((await params).branchId);
  if (!Number.isSafeInteger(id) || id <= 0) notFound();
  await requireBranchAccess(id); // proxy 之外的第二道检查
  await requireRole("branch_manager");

  const data = await loadClosing(id, (await searchParams).date);
  const [t, tm, tr, format, locale] = await Promise.all([
    getTranslations("Closing"),
    getTranslations("Billing.methods"),
    getTranslations("CancelReason"),
    getFormatter(),
    getLocale(),
  ]);
  const { takings, date, today, branch } = data;
  const isToday = date === today;
  const money = (c: number) => format.number(c / 100, "price");
  const time = (ms: number) => format.dateTime(new Date(ms), { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: branch.timeZone });
  // date 是日历日：按 UTC 解析和格式化，服务器时区不会让它错一天。
  const dayText = format.dateTime(new Date(`${date}T00:00:00Z`), { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const branchName = localize(branch.name, locale);
  const href = (d: string) => `/branch/${id}/closing?date=${d}`;
  const empty = takings.bills === 0 && data.cancellations.length === 0 && data.writeOffs.length === 0 && data.open.length === 0;
  const cash = takings.methods.find((m) => m.method === "cash")!;
  const recorded = data.writeOffs.reduce((n, w) => n + (w.totalCents ?? 0), 0);
  const unrecorded = data.writeOffs.filter((w) => w.totalCents === null);

  return (
    <div className="space-y-5 print:space-y-3 print:text-xs">
      <div className="print:hidden">
        <PageHeader
          titleInBar
          title={t("title")}
          description={t("description", { branch: branchName })}
          actions={
            <>
              <Button variant="outline" className="h-11" nativeButton={false} render={<a href={`/branch/${id}/closing/export?date=${date}`} download />}>
                <Download aria-hidden />
                {t("export")}
              </Button>
              <PrintButton />
            </>
          }
        />
      </div>

      <nav aria-label={t("pickDay")} className="flex flex-wrap items-center gap-2 print:hidden">
        <Button variant="outline" size="icon" className="size-11" nativeButton={false} render={<Link href={href(addDays(date, -1))} aria-label={t("previousDay")} />}>
          <ChevronLeft aria-hidden />
        </Button>
        <form action={`/branch/${id}/closing`} className="flex items-center gap-2">
          <DateField key={date} label={t("day")} name="date" required defaultValue={date} className="h-11 w-52 rounded-xl bg-card" />
          <Button type="submit" variant="outline" className="h-11">
            {t("show")}
          </Button>
        </form>
        {!isToday && (
          <>
            <Button variant="outline" size="icon" className="size-11" nativeButton={false} render={<Link href={href(addDays(date, 1))} aria-label={t("nextDay")} />}>
              <ChevronRight aria-hidden />
            </Button>
            <Button variant="ghost" className="h-11" nativeButton={false} render={<Link href={`/branch/${id}/closing`} />}>
              {t("backToToday")}
            </Button>
          </>
        )}
      </nav>
      <p className="text-xs text-muted-foreground print:hidden">{t("dayRule", { hours: CLOSING_GRACE_HOURS })}</p>

      <header className="hidden border-b pb-2 print:block">
        <h1 className="text-base font-bold">{t("title")}</h1>
        <p className="font-medium [overflow-wrap:anywhere]">{branchName}</p>
        <p>
          {t("day")}: {dayText}
        </p>
        <p>{t("printedAt", { time: format.dateTime(new Date(), { dateStyle: "medium", timeStyle: "short", timeZone: branch.timeZone }) })}</p>
      </header>

      {isToday && (
        <div role="status" className="flex gap-3 rounded-2xl border border-status-dining/50 bg-status-dining-soft p-4 text-sm text-status-dining-foreground print:rounded-none print:border-foreground print:bg-card print:p-2 print:text-foreground">
          <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 print:hidden" />
          <div className="min-w-0 space-y-1">
            <p className="font-semibold">{t("incomplete.title", { day: dayText })}</p>
            {data.open.length === 0 ? (
              <p>{t("incomplete.none")}</p>
            ) : (
              <>
                <p>{t("incomplete.open", { count: data.open.length })}</p>
                <ul className="flex flex-wrap gap-x-4 gap-y-0.5 tabular-nums">
                  {data.open.map((o) => (
                    <li key={o.tableCode}>
                      {t("bills.table", { code: o.tableCode })}: {o.totalCents === null ? t("beforeCharges", { amount: money(o.subtotalCents) }) : money(o.totalCents)}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        </div>
      )}

      {empty ? (
        <EmptyState
          icon={CalendarCheck}
          title={t("empty.title", { day: dayText })}
          description={data.freeCloses > 0 ? t("writeOffs.freeCloses", { count: data.freeCloses }) : t("empty.body")}
          action={
            <Button variant="outline" className="h-11" nativeButton={false} render={<Link href={href(addDays(date, -1))} />}>
              {t("previousDay")}
            </Button>
          }
        />
      ) : (
        <>
          <div className="grid items-start gap-4 md:grid-cols-2 print:block print:space-y-3">
            <Card title={t("takings.title")}>
              <p className="text-3xl font-semibold tracking-tight tabular-nums print:text-xl" data-testid="closing-total">
                {money(takings.totalCents)}
              </p>
              <p className="mt-1 text-sm text-muted-foreground print:text-xs">
                {t("takings.bills", { count: takings.bills })}
                {takings.averageCents !== null && ` · ${t("takings.average", { amount: money(takings.averageCents) })}`}
              </p>
              <Rows
                className="mt-3 border-t pt-3"
                rows={[
                  [t("takings.subtotal"), money(takings.subtotalCents)],
                  ...takings.charges.map((c): [string, string] => [c.name, money(c.amountCents)]),
                  [t("takings.total"), money(takings.totalCents)],
                ]}
                strongLast
              />
            </Card>

            {/* 付款方式和清点现金叠在右栏，和左边的营业额大致等高。 */}
            <div className="space-y-4 print:space-y-3">
              <Card title={t("methods.title")}>
                <Rows rows={takings.methods.map((m) => [`${tm(m.method)} · ${t("takings.bills", { count: m.bills })}`, money(m.totalCents)])} />
              </Card>

              <Card title={t("cash.title")}>
                <CashCount key={date} expectedCents={cash.totalCents} />
              </Card>
            </div>
          </div>

          <Card title={t("bills.title")}>
            {data.bills.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("bills.none")}</p>
            ) : (
              <>
                {!isToday && <p className="mb-3 text-sm text-muted-foreground print:hidden">{t("bills.locked")}</p>}
                <BillList bills={data.bills} timeZone={branch.timeZone} correct={isToday ? correctPaymentMethodAction.bind(null, id) : null} />
              </>
            )}
          </Card>

          <div className="grid items-start gap-4 lg:grid-cols-2 print:block print:space-y-3">
            <Card title={t("cancelled.title")}>
              {data.cancellations.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("cancelled.none")}</p>
              ) : (
                <>
                  <p className="text-sm font-semibold">{t("cancelled.total", { count: data.cancelled.quantity, amount: money(data.cancelled.valueCents) })}</p>
                  <Rows className="mt-2" rows={data.cancelled.byReason.map((r) => [`${tr(r.reason)} · ${r.quantity}×`, money(r.valueCents)])} />
                  <ul className="mt-3 divide-y border-t text-sm print:text-xs">
                    {data.cancellations.map((c) => (
                      <li key={c.id} className="flex break-inside-avoid justify-between gap-3 py-2 last:pb-0 print:py-1">
                        <div className="min-w-0 [overflow-wrap:anywhere]">
                          <p className="font-medium">
                            {c.quantity}× {localize(c.name, locale)}
                          </p>
                          <p className="text-muted-foreground">
                            <span className="tabular-nums">{time(c.at)}</span> · {t("bills.table", { code: c.tableCode })} · {tr(c.reason)} ·{" "}
                            {t(c.served ? "cancelled.served" : "cancelled.notServed")} · {t("by", { name: c.by ?? t("bills.unknownStaff") })}
                          </p>
                          {c.note && <p className="text-muted-foreground">{c.note}</p>}
                        </div>
                        <span className="shrink-0 tabular-nums">{money(c.valueCents)}</span>
                      </li>
                    ))}
                  </ul>
                  <p className="mt-2 text-xs text-muted-foreground">{t("cancelled.hint")}</p>
                </>
              )}
            </Card>

            <Card title={t("writeOffs.title")}>
              {data.writeOffs.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("writeOffs.none")}</p>
              ) : (
                <>
                  <p className="text-sm font-semibold">{t("writeOffs.total", { count: data.writeOffs.length, amount: money(recorded) })}</p>
                  {unrecorded.length > 0 && (
                    <p className="mt-1 text-sm">{t("writeOffs.unrecorded", { count: unrecorded.length, amount: money(unrecorded.reduce((n, w) => n + w.subtotalCents, 0)) })}</p>
                  )}
                  <ul className="mt-3 divide-y border-t text-sm print:text-xs">
                    {data.writeOffs.map((w) => (
                      <li key={w.id} className="flex break-inside-avoid justify-between gap-3 py-2 last:pb-0 print:py-1">
                        <div className="min-w-0">
                          <p className="font-medium">
                            <span className="tabular-nums">{time(w.at)}</span> · {t("bills.table", { code: w.tableCode })}
                          </p>
                          <p className="text-muted-foreground">
                            {w.backfilled ? t("writeOffs.backfilled") : t("by", { name: w.by ?? t("bills.unknownStaff") })}
                          </p>
                          <p className="text-muted-foreground">{t("beforeCharges", { amount: money(w.subtotalCents) })}</p>
                        </div>
                        <span className={cn("shrink-0 tabular-nums", w.totalCents === null && "text-muted-foreground")}>
                          {w.totalCents === null ? t("writeOffs.noTotal") : money(w.totalCents)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {data.freeCloses > 0 && <p className="mt-3 border-t pt-3 text-xs text-muted-foreground">{t("writeOffs.freeCloses", { count: data.freeCloses })}</p>}
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="min-w-0 rounded-2xl border bg-card p-4 shadow-xs sm:p-5 print:rounded-none print:border-0 print:border-b print:p-0 print:pb-3 print:shadow-none">
      <h2 className="mb-3 text-sm font-semibold tracking-tight print:mb-1 print:uppercase">{title}</h2>
      {children}
    </section>
  );
}

function Rows({ rows, strongLast, className }: { rows: [string, string][]; strongLast?: boolean; className?: string }) {
  return (
    <dl className={cn("space-y-1.5 text-sm tabular-nums print:space-y-0.5 print:text-xs", className)}>
      {rows.map(([label, value], i) => (
        <div key={i} className={cn("flex justify-between gap-3", strongLast && i === rows.length - 1 && "border-t pt-2 font-semibold print:pt-1")}>
          <dt className="min-w-0 [overflow-wrap:anywhere]">{label}</dt>
          <dd className="shrink-0">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function ClosingSkeleton() {
  return (
    <div aria-busy className="space-y-5">
      <div className="space-y-2 border-b pb-5">
        <Skeleton className="h-7 w-40" />
        <Skeleton className="h-4 w-80 max-w-full" />
      </div>
      <Skeleton className="h-11 w-72 max-w-full" />
      <div className="grid gap-4 md:grid-cols-2">
        {[0, 1].map((i) => (
          <Skeleton key={i} className="h-44 rounded-2xl" />
        ))}
      </div>
      <Skeleton className="h-64 rounded-2xl" />
    </div>
  );
}
