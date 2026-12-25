"use client";

import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Link, usePathname } from "@/i18n/navigation";
import { cn } from "@/lib/utils";

/** 轮询收到 401 / 403：说清楚不是断网，给一个回来还停在这页的登录链接。 */
export function SessionExpired({ className }: { className?: string }) {
  const t = useTranslations("SessionExpired");
  const pathname = usePathname();
  const search = useSearchParams().toString(); // 订座页正在看的日期在 ?date= 里
  const next = search ? `${pathname}?${search}` : pathname;
  return (
    <div role="alert" className={cn("flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-lg border border-status-dining/40 bg-status-dining-soft px-3 py-2 text-sm text-status-dining-foreground", className)}>
      <p>{t("body")}</p>
      <Button nativeButton={false} variant="outline" className="h-11" render={<Link href={{ pathname: "/login", query: { next } }} />}>
        {t("action")}
      </Button>
    </div>
  );
}
