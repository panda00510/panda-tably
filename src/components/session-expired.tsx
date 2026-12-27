"use client";

import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Link, usePathname } from "@/i18n/navigation";
import { playDing, unlockAudio, useSoundPref } from "@/lib/alert-sound";
import { cn } from "@/lib/utils";

/**
 * 轮询收到 401 / 403：说清楚不是断网，给一个回来还停在这页的登录链接。
 * 之后收不到新单了，所以固定在顶部（lg 以下让开 h-14 的顶栏）并响一声，跟随本机提示音开关。
 * 页面上从没点过时浏览器不给出声，只能看到提示。
 */
export function SessionExpired({ className }: { className?: string }) {
  const t = useTranslations("SessionExpired");
  const pathname = usePathname();
  const search = useSearchParams().toString(); // 订座页正在看的日期在 ?date= 里
  const next = search ? `${pathname}?${search}` : pathname;
  const sound = useSoundPref();
  useEffect(() => {
    if (!sound) return;
    unlockAudio();
    const timer = setTimeout(playDing, 150); // 等 resume 生效
    return () => clearTimeout(timer);
  }, [sound]);
  return (
    <div role="alert" className={cn("sticky top-14 z-30 lg:top-0 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-lg border border-status-dining/40 bg-status-dining-soft px-3 py-2 text-sm text-status-dining-foreground", className)}>
      <p>{t("body")}</p>
      <Button nativeButton={false} variant="outline" className="h-11" render={<Link href={{ pathname: "/login", query: { next } }} />}>
        {t("action")}
      </Button>
    </div>
  );
}
