import { Suspense } from "react";
import { BrandMark } from "@/components/brand-mark";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { ThemeToggle } from "@/components/theme-toggle";
import { Link } from "@/i18n/navigation";

// 食客订座页的外壳：窄屏优先，页头只有品牌和语言/主题切换。公开页面，没有任何员工入口。
export default function BookLayout({ children }: LayoutProps<"/[locale]/book">) {
  return (
    <div className="flex flex-1 flex-col bg-background bg-ambient-pandan">
      <header className="sticky top-0 z-20 border-b border-border/60 bg-background/85 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-4xl items-center justify-between gap-2 px-4">
          <Link
            href="/book"
            className="group flex min-h-11 items-center gap-2.5 rounded-xl whitespace-nowrap outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
          >
            <BrandMark size="sm" />
            <span className="font-semibold tracking-tight">Panda Tably</span>
          </Link>
          {/* 语言切换要读当前路径（运行时数据），放进 Suspense，页头其余部分仍是静态外壳。 */}
          <div className="flex items-center gap-2">
            <Suspense fallback={<div aria-hidden className="h-11 w-28" />}>
              <LocaleSwitcher touch />
            </Suspense>
            <ThemeToggle touch />
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-4 sm:py-6">{children}</main>
    </div>
  );
}
