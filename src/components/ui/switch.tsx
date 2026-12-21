import type { ComponentProps } from "react";
import { cn } from "@/lib/utils";

/**
 * 开关。用原生 button + role="switch"，键盘和读屏都能用；点击区域 44px 高，方便平板上手指点。
 * tone="warning" 用于「售罄」这类打开后要引起注意的状态。
 */
export function Switch({
  checked,
  onCheckedChange,
  tone = "default",
  className,
  ...props
}: { checked: boolean; onCheckedChange: (checked: boolean) => void; tone?: "default" | "warning" } & Omit<
  ComponentProps<"button">,
  "onChange" | "role"
>) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        "group/switch inline-flex h-11 shrink-0 items-center rounded-full outline-none disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
      {...props}
    >
      <span
        className={cn(
          "relative inline-flex h-6 w-11 items-center rounded-full transition-colors group-focus-visible/switch:ring-3 group-focus-visible/switch:ring-ring/50",
          !checked ? "bg-input" : tone === "warning" ? "bg-status-dining" : "bg-primary",
        )}
      >
        <span
          className={cn(
            "block size-5 rounded-full bg-background shadow-sm transition-transform motion-reduce:transition-none",
            checked ? "translate-x-5.5" : "translate-x-0.5",
          )}
        />
      </span>
    </button>
  );
}
