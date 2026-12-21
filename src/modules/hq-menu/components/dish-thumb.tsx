"use client";

import { UtensilsCrossed } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";

/** 菜品缩略图。没图或图片打不开时显示占位图标，不留破图。 */
export function DishThumb({ src, className }: { src: string | null; className?: string }) {
  const [broken, setBroken] = useState<string | null>(null);
  return (
    <div className={cn("flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted", className)}>
      {src && broken !== src ? (
        // 图片地址由总部随意填写（任意域名），不走 next/image 的域名白名单和优化。
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" loading="lazy" onError={() => setBroken(src)} className="size-full object-cover" />
      ) : (
        <UtensilsCrossed aria-hidden className="size-4 text-muted-foreground" />
      )}
    </div>
  );
}
