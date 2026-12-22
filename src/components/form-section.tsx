import type { ReactNode } from "react";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

/**
 * 设置页的一节：标题和说明 + 装字段的卡片。默认 ≥1024px 左右两栏。
 * wide：卡片里内容宽（时间行、税费行）或整页都是设置项时用，<1280px 时标题在上、卡片占满整行。
 * flush：卡片里是分隔线列表，不要内边距。
 */
export function FormSection({
  title,
  description,
  wide,
  flush,
  children,
}: {
  title: string;
  description: ReactNode;
  wide?: boolean;
  flush?: boolean;
  children: ReactNode;
}) {
  return (
    <section className={cn("grid gap-x-10 gap-y-4", wide ? "xl:grid-cols-[15rem_minmax(0,1fr)]" : "lg:grid-cols-[15rem_1fr]")}>
      <div className="space-y-1.5 pt-1">
        <h2 className="text-sm font-semibold tracking-tight">{title}</h2>
        <p className="text-sm leading-relaxed text-muted-foreground">{description}</p>
      </div>
      <div className={cn("min-w-0 rounded-2xl border bg-card shadow-xs", flush ? "overflow-hidden" : "space-y-4 p-5 sm:p-6")}>{children}</div>
    </section>
  );
}

/** 一个表单字段：标签、输入框（可带单位）、错误（有错误时替换提示文字）。 */
export function FormField({
  id,
  label,
  hint,
  error,
  unit,
  className,
  children,
}: {
  id: string;
  label: ReactNode;
  hint?: ReactNode;
  error?: string | false;
  /** 数字后面的单位（分钟、人、%）。 */
  unit?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <Label htmlFor={id}>{label}</Label>
      {unit ? (
        <div className="flex items-center gap-2">
          {children}
          <span className="shrink-0 text-sm text-muted-foreground">{unit}</span>
        </div>
      ) : (
        children
      )}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : (
        hint && <p className="text-sm text-muted-foreground">{hint}</p>
      )}
    </div>
  );
}
