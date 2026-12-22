import { notFound } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { Inbox } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Toaster } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";
import { TABLE_STATES, type FloorTable, type TableState } from "@/modules/branch-tables";
import { TableCard, TableStatusBadge } from "@/modules/branch-tables/components";
import { ToastDemo } from "./toast-demo";

// 设计规范预览页，只在开发环境可见。

const swatches = [
  { token: "brand / primary", className: "bg-primary" },
  { token: "foreground", className: "bg-foreground" },
  { token: "muted-foreground", className: "bg-muted-foreground" },
  { token: "border", className: "bg-border" },
  { token: "muted", className: "bg-muted" },
  { token: "background", className: "bg-background ring-1 ring-border ring-inset" },
  { token: "destructive", className: "bg-destructive" },
];

// 固定的示例时间，避免页面依赖「当前时间」。
const NOW = new Date("2026-12-20T11:00:00Z").getTime();
const ago = (minutes: number) => NOW - minutes * 60_000;
const ahead = (minutes: number) => NOW + minutes * 60_000;

const sample = (
  id: number,
  code: string,
  capacityMax: number,
  state: TableState,
  extra: Partial<Pick<FloorTable, "session" | "nextReservationAt">> = {},
): FloorTable => ({ id, code, areaId: 1, capacityMin: 1, capacityMax, posX: null, posY: null, state, session: null, nextReservationAt: null, reservationId: null, ...extra });

const floor: FloorTable[] = [
  sample(1, "A1", 2, "free"),
  sample(2, "A2", 2, "dining", { session: { id: 1, partySize: 2, openedAt: ago(35), closedAt: null, expectedEndAt: ahead(55) } }),
  sample(3, "A3", 4, "reserved", { nextReservationAt: ahead(30) }),
  sample(4, "A4", 4, "cleaning", { session: { id: 2, partySize: 3, openedAt: ago(80), closedAt: ago(6), expectedEndAt: null } }),
  sample(5, "B1", 6, "dining", { session: { id: 3, partySize: 6, openedAt: ago(72), closedAt: null, expectedEndAt: ahead(18) }, nextReservationAt: ahead(90) }),
  sample(6, "B2", 4, "free", { nextReservationAt: ahead(150) }),
  sample(7, "B3", 8, "reserved", { nextReservationAt: ahead(45) }),
  sample(8, "B4", 2, "free"),
];

export default function TokensPage() {
  const t = useTranslations("DevTokens");
  const format = useFormatter();
  if (process.env.NODE_ENV === "production") notFound();

  return (
    <main className="mx-auto w-full max-w-5xl space-y-12 px-4 py-8 sm:px-8">
      <header className="flex items-start justify-between gap-4">
        <div className="space-y-2">
          <h1 className="text-2xl font-semibold tracking-tight">{t("title")}</h1>
          <p className="max-w-prose text-sm text-muted-foreground">{t("intro")}</p>
        </div>
        <LocaleSwitcher />
      </header>

      <Section title={t("colors")}>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
          {swatches.map((s) => (
            <div key={s.token} className="space-y-1.5">
              <div className={cn("h-14 rounded-lg", s.className)} />
              <p className="font-mono text-xs text-muted-foreground">{s.token}</p>
            </div>
          ))}
        </div>
      </Section>

      <Section title={t("tableStatus")} hint={t("tableStatusHint")}>
        <div className="flex flex-wrap gap-2">
          {TABLE_STATES.map((s) => (
            <TableStatusBadge key={s} status={s} />
          ))}
        </div>

        <h3 className="pt-4 text-sm font-medium">{t("floor")}</h3>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {floor.map((table) => (
            <TableCard key={table.id} table={table} now={NOW} />
          ))}
        </div>
      </Section>

      <Section title={t("buttons")}>
        <div className="flex flex-wrap gap-2">
          <Button size="lg">{t("confirm")}</Button>
          <Button size="lg" variant="outline">
            {t("edit")}
          </Button>
          <Button size="lg" variant="secondary">
            {t("later")}
          </Button>
          <Button size="lg" variant="ghost">
            {t("skip")}
          </Button>
          <Button size="lg" variant="destructive">
            {t("cancel")}
          </Button>
        </div>
      </Section>

      <Section title={t("shadows")}>
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          {[
            { name: "rounded-md + shadow-xs", className: "rounded-md shadow-xs" },
            { name: "rounded-lg + shadow-sm", className: "rounded-lg shadow-sm" },
            { name: "rounded-xl + shadow-md", className: "rounded-xl shadow-md" },
            { name: "rounded-2xl + shadow-float", className: "rounded-2xl shadow-float" },
          ].map((s) => (
            <div key={s.name} className={cn("flex h-24 items-end bg-card p-3 ring-1 ring-border/60", s.className)}>
              <span className="font-mono text-xs text-muted-foreground">{s.name}</span>
            </div>
          ))}
        </div>
      </Section>

      <Section title={t("type")}>
        <div className="max-w-sm space-y-3 rounded-2xl border bg-card p-4">
          <div className="flex items-start justify-between gap-4">
            <div className="space-y-1">
              <p className="text-base font-semibold">{t("sampleDish")}</p>
              <p className="text-sm text-muted-foreground">{t("sampleDesc")}</p>
            </div>
            <p className="text-base font-semibold tabular-nums">
              {format.number(6.8, "price")}
            </p>
          </div>
        </div>
        <div className="max-w-sm">
          <button
            type="button"
            className="flex h-12 w-full items-center justify-between rounded-full bg-primary px-5 text-sm font-medium text-primary-foreground shadow-float"
          >
            <span>
              {t("viewCart")} <span className="text-primary-foreground/80">({t("cartItems", { count: 3 })})</span>
            </span>
            <span className="tabular-nums">{format.number(24.6, "price")}</span>
          </button>
        </div>
      </Section>

      <Section title={t("states")} hint={t("statesHint")}>
        <ToastDemo />
        <div className="grid gap-4 md:grid-cols-2">
          <EmptyState
            icon={Inbox}
            title={t("emptyTitle")}
            description={t("emptyBody")}
            action={<Button>{t("emptyAction")}</Button>}
          />
          <div aria-busy className="space-y-3 rounded-2xl border p-5">
            <Skeleton className="h-5 w-40" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-24 w-full" />
          </div>
        </div>
      </Section>
      <Toaster position="bottom-right" />
    </main>
  );
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="space-y-4">
      <div className="space-y-1 border-b pb-2">
        <h2 className="text-base font-semibold">{title}</h2>
        {hint && <p className="max-w-prose text-sm text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </section>
  );
}
