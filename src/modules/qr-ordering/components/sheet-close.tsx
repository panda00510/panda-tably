"use client";

import { X } from "lucide-react";
import { useTranslations } from "next-intl";
import { SheetClose } from "@/components/ui/sheet";
import { cn } from "@/lib/utils";

/** 食客页弹层的关闭按钮：44px（默认的那个只有 28px）。配合 SheetContent 的 showCloseButton={false} 用。 */
export function CloseSheetButton({ className }: { className?: string }) {
  const t = useTranslations("Guest");
  return (
    <SheetClose
      aria-label={t("close")}
      className={cn(
        "absolute top-2.5 right-2.5 z-10 flex size-11 items-center justify-center rounded-full bg-popover/85 text-muted-foreground shadow-xs outline-none backdrop-blur-xs hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50",
        className,
      )}
    >
      <X aria-hidden className="size-5" />
    </SheetClose>
  );
}
