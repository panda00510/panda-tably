import { ArrowLeft, CalendarCheck2, ChefHat, LayoutGrid } from "lucide-react";
import { useTranslations } from "next-intl";
import { Suspense } from "react";
import { BrandMark } from "@/components/brand-mark";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { ThemeToggle } from "@/components/theme-toggle";
import { Skeleton } from "@/components/ui/skeleton";
import { Link } from "@/i18n/navigation";
import { LoginForm } from "@/modules/auth/components";

export default function LoginPage() {
  const t = useTranslations("Auth");
  const nav = useTranslations("StaffShell");

  return (
    <main className="relative flex flex-1 items-center justify-center overflow-hidden bg-background bg-ambient-hero p-4 sm:p-6">
      <div aria-hidden className="pointer-events-none absolute inset-0 bg-dot-grid opacity-50" />

      <div className="absolute top-4 left-4 z-10 sm:top-6 sm:left-6">
        <Link
          href="/"
          className="inline-flex h-9 items-center gap-1.5 rounded-xl border bg-card/85 px-3 text-sm font-medium text-muted-foreground shadow-xs backdrop-blur-sm transition-colors hover:border-primary/35 hover:text-foreground"
        >
          <ArrowLeft aria-hidden className="size-4" />
          <span>{t("backHome")}</span>
        </Link>
      </div>

      <div className="absolute top-4 right-4 z-10 flex items-center gap-2 sm:top-6 sm:right-6">
        <Suspense fallback={<div aria-hidden className="h-9 w-24" />}>
          <LocaleSwitcher />
        </Suspense>
        <ThemeToggle />
      </div>

      {/* 桌面端双栏品牌卡片，移动端精简居中卡片 */}
      <div className="relative z-10 grid w-full max-w-sm overflow-hidden rounded-3xl border bg-card/95 shadow-lg backdrop-blur-md animate-fade-up md:max-w-3xl md:grid-cols-[1fr_1.05fr]">
        <div className="relative hidden flex-col justify-between overflow-hidden border-r border-border/70 bg-brand-soft/65 p-8 md:flex">
          <div aria-hidden className="pointer-events-none absolute inset-0 bg-dot-grid opacity-50" />
          <div className="relative space-y-5">
            <Link
              href="/"
              className="group inline-flex items-center gap-2.5 rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              <BrandMark size="lg" />
              <span className="text-lg font-semibold tracking-tight">Panda Tably</span>
            </Link>
            <div className="space-y-2">
              <h2 className="text-2xl font-semibold tracking-tight text-balance">{t("brandHeadline")}</h2>
              <p className="text-sm leading-relaxed text-muted-foreground">{t("brandNote")}</p>
            </div>
          </div>

          <div className="relative flex flex-wrap gap-2 pt-8">
            {[
              { icon: LayoutGrid, label: nav("overview") },
              { icon: CalendarCheck2, label: nav("reservations") },
              { icon: ChefHat, label: nav("kitchen") },
            ].map((pill) => (
              <span
                key={pill.label}
                className="inline-flex items-center gap-1.5 rounded-full border border-primary/20 bg-card/90 px-3 py-1.5 text-xs font-medium text-foreground shadow-xs"
              >
                <pill.icon aria-hidden className="size-3.5 text-brand" />
                {pill.label}
              </span>
            ))}
          </div>
        </div>

        <div className="space-y-6 p-6 sm:p-8">
          <div className="space-y-3">
            <Link
              href="/"
              className="group inline-flex items-center gap-2.5 rounded-xl outline-none focus-visible:ring-3 focus-visible:ring-ring/50 md:hidden"
            >
              <BrandMark size="lg" />
              <span className="text-base font-semibold tracking-tight">Panda Tably</span>
            </Link>
            <div className="space-y-1">
              <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">{t("title")}</h1>
              <p className="text-sm leading-relaxed text-muted-foreground">{t("subtitle")}</p>
            </div>
          </div>
          {/* 表单读取 ?next= 属于运行时数据，放在 Suspense 里，页面其余部分仍是静态外壳。 */}
          <Suspense fallback={<LoginSkeleton />}>
            <LoginForm />
          </Suspense>
        </div>
      </div>
    </main>
  );
}

// 形状对应表单：两个输入框 + 提交按钮，加载完不跳动。
function LoginSkeleton() {
  return (
    <div aria-busy className="space-y-4">
      <Skeleton className="h-[4.25rem] w-full rounded-xl" />
      <Skeleton className="h-[4.25rem] w-full rounded-xl" />
      <Skeleton className="mt-5 h-11 w-full rounded-xl" />
    </div>
  );
}
