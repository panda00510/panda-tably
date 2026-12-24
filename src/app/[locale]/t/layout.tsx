import type { Metadata } from "next";
import { Suspense } from "react";
import { BrandMark } from "@/components/brand-mark";
import { LocaleSwitcher } from "@/components/locale-switcher";
import { ThemeToggle } from "@/components/theme-toggle";
import { Toaster } from "@/components/ui/sonner";

// 桌上二维码的页面不该出现在搜索结果里。
export const metadata: Metadata = { robots: { index: false, follow: false } };

// 扫码点单的外壳：窄屏优先，页头只有品牌和语言/主题切换（每台手机自己选语种，存在自己的 cookie 里）。公开页面，没有员工入口。
// 内容区不限宽，由页面自己控制，这样吸顶的分类栏可以铺满整行。
export default function GuestTableLayout({ children }: LayoutProps<"/[locale]/t">) {
  return (
    <div className="flex flex-1 flex-col bg-background">
      <header className="sticky top-0 z-20 border-b border-border/60 bg-background/85 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-4xl items-center justify-between gap-2 px-4">
          <div className="flex items-center gap-2.5 whitespace-nowrap">
            <BrandMark size="sm" />
            <span className="font-semibold tracking-tight">Panda Tably</span>
          </div>
          <div className="flex items-center gap-2">
            <Suspense fallback={<div aria-hidden className="h-11 w-28" />}>
              <LocaleSwitcher />
            </Suspense>
            <ThemeToggle />
          </div>
        </div>
      </header>
      <main className="flex-1">{children}</main>
      <Toaster position="top-center" offset={64} mobileOffset={{ top: 64 }} />
    </div>
  );
}
