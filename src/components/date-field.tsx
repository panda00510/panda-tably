"use client";

// 选一个任意日期。原生日期框按浏览器语言显示（中文界面里会出现 12/22/2026），所以自己用界面语种写日期，
// 上面盖一个透明的原生控件：点了还是系统自带的日期选择器，键盘和读屏也照常。
import { CalendarDays } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useState } from "react";
import { cn } from "@/lib/utils";

export function DateField({
  label,
  value,
  defaultValue = "",
  onChange,
  name,
  min,
  required,
  invalid,
  missing,
  className,
}: {
  label: string;
  /** 受控用法；不给就自己记（GET 表单里配合 name / defaultValue）。 */
  value?: string;
  defaultValue?: string;
  onChange?: (date: string) => void;
  name?: string;
  min?: string;
  required?: boolean;
  invalid?: boolean;
  /** 还没选：保存时让焦点能跳过来，但先不标红。 */
  missing?: boolean;
  className?: string;
}) {
  const t = useTranslations("DateField");
  const format = useFormatter();
  const [own, setOwn] = useState(defaultValue);
  const date = value ?? own;
  // 按 UTC 解析和格式化：浏览器时区不会让日期错一天。
  const text = date ? format.dateTime(new Date(`${date}T00:00:00Z`), { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : t("pick");

  return (
    <span
      className={cn(
        "relative flex h-10 min-w-0 items-center gap-2 rounded-lg border border-input bg-background px-3 text-sm tabular-nums shadow-xs focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/50",
        invalid && "border-destructive",
        className,
      )}
    >
      <CalendarDays aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span aria-hidden className={cn("truncate", !date && "text-muted-foreground")}>
        {text}
      </span>
      <input
        type="date"
        aria-label={label}
        aria-invalid={invalid || undefined}
        data-invalid={missing || undefined}
        name={name}
        min={min}
        required={required}
        value={date}
        onChange={(e) => {
          setOwn(e.target.value);
          onChange?.(e.target.value);
        }}
        onClick={(e) => {
          try {
            e.currentTarget.showPicker();
          } catch {
            /* 浏览器不支持就用它自己的行为 */
          }
        }}
        className="absolute inset-0 size-full cursor-pointer opacity-0"
      />
    </span>
  );
}
