"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";

/**
 * 菜品缩略图（4:3）。没有图或图片打不开时什么都不渲染：列表行直接变成纯文字行，不放占位灰块（§41 原则 6）。
 * 所以它要放在文字右边，有图没图的行文字才能对齐。
 */
export function DishThumb({ src, className }: { src: string | null; className?: string }) {
  const [broken, setBroken] = useState<string | null>(null);
  if (!src || broken === src) return null;
  return (
    // 外链图片可能来自任意域名，不走 next/image；本站上传的图已经压到 200KB 以内。
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt=""
      loading="lazy"
      onError={() => setBroken(src)}
      className={cn("h-9 w-12 shrink-0 rounded-lg bg-muted object-cover sm:h-12 sm:w-16", className)}
    />
  );
}
