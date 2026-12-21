import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";

/**
 * 空状态：说明这里为什么是空的，并给出下一步动作。
 * 文案要写「接下来做什么」，不要只写「暂无数据」。
 */
export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
}: {
  icon: LucideIcon;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="relative flex flex-col items-center overflow-hidden rounded-2xl border border-dashed border-border/90 bg-card/60 px-6 py-14 text-center">
      <div aria-hidden className="pointer-events-none absolute inset-0 bg-dot-grid opacity-40" />
      <div className="relative flex size-13 items-center justify-center rounded-2xl border border-primary/15 bg-brand-soft text-brand shadow-xs">
        <Icon aria-hidden className="size-6" />
      </div>
      <h2 className="relative mt-4 text-base font-semibold tracking-tight">{title}</h2>
      {description && <p className="relative mt-1.5 max-w-sm text-sm leading-relaxed text-muted-foreground">{description}</p>}
      {action && <div className="relative mt-5">{action}</div>}
    </div>
  );
}
