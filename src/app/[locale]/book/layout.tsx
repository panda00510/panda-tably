import { Toaster } from "@/components/ui/sonner";
import { GuestHeader } from "./_components/guest-header";

// 食客订座页的外壳：窄屏优先。公开页面，没有任何员工入口。
export default function BookLayout({ children }: LayoutProps<"/[locale]/book">) {
  return (
    <div className="flex flex-1 flex-col bg-background bg-ambient-pandan">
      <GuestHeader />
      <main className="mx-auto w-full max-w-4xl flex-1 px-4 py-4 sm:py-6">{children}</main>
      <Toaster position="top-center" offset={64} mobileOffset={{ top: 64 }} />
    </div>
  );
}
