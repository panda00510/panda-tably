import { Suspense } from "react";
import { BrandMark } from "@/components/brand-mark";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { ThemeToggle } from "@/components/theme-toggle";
import { Link } from "@/i18n/navigation";

// 食客页共用的页头（首页和订座区）：品牌回首页，语言 / 主题切换。没有员工入口。
export function GuestHeader() {
  return (
    <header className="sticky top-0 z-20 border-b border-border/60 bg-background/85 backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-4xl items-center justify-between gap-2 px-4">
        <Link href="/" className="group flex min-h-11 items-center gap-2.5 rounded-xl whitespace-nowrap outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
          <BrandMark size="sm" />
          <span className="font-semibold tracking-tight">Panda Tably</span>
        </Link>
        {/* 语言切换要读当前路径（运行时数据），放进 Suspense，页头其余部分仍是静态外壳。 */}
        <div className="flex items-center gap-2">
          <Suspense fallback={<div aria-hidden className="h-11 w-28" />}>
            <LocaleSwitcher />
          </Suspense>
          <ThemeToggle />
        </div>
      </div>
    </header>
  );
}
