import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * 后台页面顶部：标题、一句说明、右侧操作按钮。标题过长就换行（不截断），按钮放不下就折到下一行。
 * titleInBar：标题和侧栏里的页面名一样的页面用。窄屏（没有侧栏）的顶栏已经写着它，页内只留给读屏。
 */
export function PageHeader({ title, description, actions, titleInBar }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; titleInBar?: boolean }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3 border-b border-border/80 pb-5">
      <div className="min-w-0 space-y-1">
        <h1 className={cn("text-2xl font-semibold tracking-tight text-balance [overflow-wrap:anywhere]", titleInBar && "max-lg:sr-only")}>{title}</h1>
        {description && <p className="text-sm leading-relaxed text-muted-foreground">{description}</p>}
      </div>
      {actions && <div className="flex max-w-full flex-wrap items-center gap-2.5">{actions}</div>}
    </header>
  );
}
