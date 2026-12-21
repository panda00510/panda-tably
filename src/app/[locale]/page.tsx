import { ArrowRight, CalendarCheck2, ChefHat, QrCode, Sparkles } from "lucide-react";
import { useTranslations } from "next-intl";
import { Suspense } from "react";
import { BrandMark } from "@/components/brand-mark";
import { HomeShowcase } from "@/components/home-showcase";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { ThemeToggle } from "@/components/theme-toggle";
import { buttonVariants } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";
import { cn } from "@/lib/utils";

export default function Home() {
  const t = useTranslations("Home");
  const book = useTranslations("Booking");

  const features = [
    {
      step: "01",
      icon: CalendarCheck2,
      title: t("features.bookingTitle"),
      desc: t("features.bookingDesc"),
    },
    {
      step: "02",
      icon: QrCode,
      title: t("features.orderingTitle"),
      desc: t("features.orderingDesc"),
    },
    {
      step: "03",
      icon: ChefHat,
      title: t("features.kitchenTitle"),
      desc: t("features.kitchenDesc"),
    },
  ];

  return (
    <div className="relative flex flex-1 flex-col overflow-hidden bg-background bg-ambient-hero text-foreground">
      <div aria-hidden className="pointer-events-none absolute inset-0 bg-dot-grid opacity-40" />

      {/* 悬浮胶囊玻璃导航栏 */}
      <header className="sticky top-0 z-30 px-4 pt-3 sm:px-6 sm:pt-4">
        <div className="mx-auto flex h-14 max-w-6xl items-center justify-between rounded-full border border-border/75 bg-card/85 px-3 shadow-md backdrop-blur-xl sm:px-4">
          <Link
            href="/"
            className="group flex items-center gap-2.5 rounded-full pr-2 outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <BrandMark size="sm" />
            <span className="text-base font-semibold tracking-tight">Panda Tably</span>
          </Link>
          <div className="flex items-center gap-2">
            <Link
              href="/login"
              className={cn(
                buttonVariants({ variant: "ghost", size: "sm" }),
                "hidden h-9 rounded-full px-3.5 text-muted-foreground hover:bg-muted hover:text-foreground sm:inline-flex",
              )}
            >
              {t("staffPortal")}
            </Link>
            <Suspense fallback={<div aria-hidden className="h-9 w-24" />}>
              <LocaleSwitcher className="[&_select]:rounded-full" />
            </Suspense>
            <ThemeToggle className="rounded-full" />
          </div>
        </div>
      </header>

      {/* Hero 主视觉：左侧编辑杂志风排版 + 右侧实时可交互演示台 */}
      <main className="relative z-10 mx-auto flex w-full max-w-6xl flex-1 flex-col justify-center px-4 py-10 sm:px-6 sm:py-14 lg:py-18">
        <div className="grid items-center gap-10 lg:grid-cols-[minmax(0,1.08fr)_minmax(0,0.92fr)] lg:gap-12">
          <div className="text-center animate-fade-up lg:text-left">
            <div className="inline-flex items-center gap-2 rounded-full border border-primary/25 bg-brand-soft/90 px-3.5 py-1.5 text-xs font-medium text-brand shadow-xs">
              <Sparkles aria-hidden className="size-3.5" />
              <span>{t("badge")}</span>
            </div>

            <h1 className="mt-6 font-display text-4xl font-semibold tracking-tight text-balance sm:text-5xl lg:text-[3.65rem] lg:leading-[1.06]">
              {t("headline")}
            </h1>

            <p className="mx-auto mt-5 max-w-xl text-base leading-relaxed text-muted-foreground text-balance sm:text-lg lg:mx-0">
              {t("tagline")}
            </p>

            <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row lg:justify-start">
              <Link
                href="/book"
                className={cn(
                  buttonVariants({ size: "lg" }),
                  "group h-12 w-full rounded-full px-7 text-base shadow-md transition-all duration-200 hover:-translate-y-0.5 hover:shadow-lg active:translate-y-0 sm:w-auto",
                )}
              >
                <span>{book("title")}</span>
                <ArrowRight
                  aria-hidden
                  className="size-4 transition-transform duration-200 group-hover:translate-x-1 motion-reduce:transition-none"
                />
              </Link>
              <Link
                href="/login"
                className={cn(
                  buttonVariants({ variant: "outline", size: "lg" }),
                  "h-12 w-full rounded-full bg-card/90 px-7 text-base shadow-xs backdrop-blur-sm transition-all duration-200 hover:-translate-y-0.5 hover:border-primary/45 hover:bg-brand-soft/60 sm:w-auto",
                )}
              >
                {t("staffPortal")}
              </Link>
            </div>
          </div>

          <div className="mx-auto w-full max-w-md animate-fade-up-delay-1 lg:max-w-none">
            <HomeShowcase />
          </div>
        </div>

        {/* 特性卡片 Bento */}
        <section className="mt-14 grid gap-4 animate-fade-up-delay-2 sm:mt-18 md:grid-cols-3">
          {features.map((item) => (
            <div
              key={item.title}
              className="group relative overflow-hidden rounded-3xl border bg-card/90 p-6 shadow-xs backdrop-blur-sm transition-all duration-250 hover:-translate-y-1 hover:border-primary/40 hover:shadow-md motion-reduce:transition-none motion-reduce:hover:translate-y-0"
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex size-12 items-center justify-center rounded-2xl border border-primary/15 bg-brand-soft text-brand transition-transform duration-250 group-hover:scale-105 motion-reduce:transition-none">
                  <item.icon aria-hidden className="size-5.5" />
                </div>
                <span className="font-mono text-xs font-semibold text-muted-foreground/70">{item.step}</span>
              </div>
              <h2 className="mt-5 text-base font-semibold tracking-tight">{item.title}</h2>
              <p className="mt-1.5 text-sm leading-relaxed text-muted-foreground">{item.desc}</p>
            </div>
          ))}
        </section>

        {/* 底部深色品牌横幅 CTA */}
        <section className="relative mt-10 overflow-hidden rounded-3xl bg-brand-banner px-6 py-8 text-primary-foreground shadow-lg sm:mt-12 sm:px-10 sm:py-10">
          <div aria-hidden className="pointer-events-none absolute inset-0 bg-dot-grid-inverse opacity-45" />
          <div className="relative flex flex-col items-start justify-between gap-6 md:flex-row md:items-center">
            <div className="flex items-start gap-4">
              <BrandMark size="lg" inverse className="hidden sm:inline-flex" />
              <div className="space-y-1.5">
                <h2 className="font-display text-2xl font-semibold tracking-tight sm:text-3xl">
                  {t("preview.ctaBannerTitle")}
                </h2>
                <p className="max-w-xl text-sm leading-relaxed opacity-90 sm:text-base">
                  {t("preview.ctaBannerDesc")}
                </p>
              </div>
            </div>
            <Link
              href="/book"
              className="group inline-flex h-12 shrink-0 items-center gap-2 rounded-full bg-primary-foreground px-6 text-sm font-semibold text-primary shadow-md transition-all hover:-translate-y-0.5 hover:shadow-lg active:translate-y-0"
            >
              <span>{book("title")}</span>
              <ArrowRight aria-hidden className="size-4 transition-transform group-hover:translate-x-1 motion-reduce:transition-none" />
            </Link>
          </div>
        </section>
      </main>
    </div>
  );
}
