import { cn } from "@/lib/utils";

/**
 * 品牌标识：参考 SmartPanda 现代极简科技感几何熊猫轮廓——利落圆角双耳、倾斜标志性熊猫眼斑与灵动眸光，
 * 搭配精准方圆底座与品牌渐变质感。全部使用语义 token，无硬编码色值。
 */
export function BrandMark({
  className,
  size = "md",
  inverse = false,
}: {
  className?: string;
  size?: "sm" | "md" | "lg";
  /** 在深色品牌横幅上反白展示 */
  inverse?: boolean;
}) {
  const box =
    size === "sm"
      ? "size-8 rounded-xl"
      : size === "lg"
        ? "size-12 rounded-2xl"
        : "size-9 rounded-xl";
  const icon = size === "sm" ? "size-5" : size === "lg" ? "size-7.5" : "size-5.5";

  return (
    <span
      aria-hidden
      className={cn(
        "relative inline-flex shrink-0 items-center justify-center shadow-sm transition-transform duration-200 group-hover:scale-105 motion-reduce:transition-none motion-reduce:group-hover:scale-100",
        inverse
          ? "bg-primary-foreground text-primary ring-1 ring-primary-foreground/30"
          : "bg-brand-banner text-primary-foreground ring-1 ring-primary/20",
        box,
        className,
      )}
    >
      <svg viewBox="0 0 32 32" fill="none" className={icon}>
        {/* 几何利落双耳 */}
        <circle cx="8.5" cy="9.2" r="3.7" fill="currentColor" />
        <circle cx="23.5" cy="9.2" r="3.7" fill="currentColor" />
        {/* 极简几何熊猫头轮廓（略宽下颌，现代科技徽章比例） */}
        <path
          d="M5.5 16.5C5.5 11.2 10 8 16 8C22 8 26.5 11.2 26.5 16.5C26.5 22.1 22 25.5 16 25.5C10 25.5 5.5 22.1 5.5 16.5Z"
          fill="currentColor"
        />
        {/* 倾斜标志性熊猫眼斑（使用背景反色镂空） */}
        <ellipse
          cx="11.4"
          cy="16.4"
          rx="2.6"
          ry="3.2"
          transform="rotate(-16 11.4 16.4)"
          className={inverse ? "fill-primary-foreground" : "fill-primary"}
        />
        <ellipse
          cx="20.6"
          cy="16.4"
          rx="2.6"
          ry="3.2"
          transform="rotate(16 20.6 16.4)"
          className={inverse ? "fill-primary-foreground" : "fill-primary"}
        />
        {/* 灵动智慧眸光 */}
        <circle cx="11.9" cy="15.8" r="0.95" fill="currentColor" />
        <circle cx="20.1" cy="15.8" r="0.95" fill="currentColor" />
        {/* 极简几何鼻点 */}
        <path
          d="M14.6 20.1C14.6 19.55 15.2 19.2 16 19.2C16.8 19.2 17.4 19.55 17.4 20.1C17.4 20.75 16.65 21.3 16 21.3C15.35 21.3 14.6 20.75 14.6 20.1Z"
          className={inverse ? "fill-primary-foreground" : "fill-primary"}
        />
      </svg>
    </span>
  );
}
