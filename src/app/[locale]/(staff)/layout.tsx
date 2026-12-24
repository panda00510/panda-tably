import { Suspense, type ReactNode } from "react";
import { StaffShell } from "@/components/staff-shell/staff-shell";
import { StaffNavSkeleton } from "@/components/staff-shell/staff-nav";
import { Toaster } from "@/components/ui/sonner";

// 后台外壳：平板横屏 / 桌面是左侧栏 + 内容区；更窄时是顶栏 + 抽屉。
// 侧栏要读登录会话（运行时数据），所以放在 Suspense 里；内容区由各页面自己处理加载态。
export default function StaffLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex flex-1 flex-col bg-background lg:flex-row">
      <Suspense fallback={<StaffNavSkeleton />}>
        <StaffShell />
      </Suspense>
      <main className="min-w-0 flex-1 px-4 pt-5 pb-24 sm:px-6 lg:px-10 lg:py-8 print:p-0">
        <div className="mx-auto w-full max-w-6xl">{children}</div>
      </main>
      {/* 放顶部：右侧面板的付款、发送等主按钮都在底部，提示放右下角会盖住它们（鼠标停在提示上还不会消失）。 */}
      <Toaster position="top-center" offset={64} mobileOffset={{ top: 64 }} />
    </div>
  );
}
