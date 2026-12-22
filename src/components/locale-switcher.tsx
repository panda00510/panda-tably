"use client";

import { ChevronDown, Globe } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useTransition } from "react";
import { toast } from "sonner";
import { confirmLeave } from "@/components/unsaved";
import { usePathname, useRouter } from "@/i18n/navigation";
import { routing, type Locale } from "@/i18n/routing";
import { cn } from "@/lib/utils";

// 语种名用该语种自己的写法显示（English / 中文），新增语种无需改这里。
const nativeName = (l: Locale) => new Intl.DisplayNames([l], { type: "language" }).of(l) ?? l;

/**
 * onSave：已登录员工切换时，把选择记到账号上（server action）。保存失败不拦着切换，只提示一下。
 * 用到 onSave 的页面必须挂了 <Toaster />。
 */
export function LocaleSwitcher({ className, onSave }: { className?: string; onSave?: (locale: Locale) => Promise<void> }) {
  const t = useTranslations("LocaleSwitcher");
  const locale = useLocale();
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();

  return (
    // 保留原生 <select>：手机上弹出系统自带的选择器，比自绘下拉更顺手，也天然支持键盘和读屏。
    <label className={cn("relative inline-flex shrink-0 items-center text-sm", className)}>
      <span className="sr-only">{t("label")}</span>
      <Globe aria-hidden className="pointer-events-none absolute left-2.5 size-4 text-muted-foreground" />
      <select
        value={locale}
        disabled={pending}
        aria-label={t("label")}
        onChange={(e) => {
          const next = e.target.value as Locale;
          if (!confirmLeave()) return; // 受控的 <select> 会自己弹回原值
          startTransition(async () => {
            if (onSave) await onSave(next).catch(() => toast.error(t("saveFailed")));
            router.replace(pathname, { locale: next });
          });
        }}
        className="h-11 cursor-pointer appearance-none rounded-lg border border-input bg-background pr-8 pl-8 font-medium text-foreground shadow-xs transition-colors outline-none hover:bg-muted focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-wait disabled:opacity-60"
      >
        {routing.locales.map((l) => (
          <option key={l} value={l}>
            {nativeName(l)}
          </option>
        ))}
      </select>
      <ChevronDown aria-hidden className="pointer-events-none absolute right-2.5 size-4 text-muted-foreground" />
    </label>
  );
}
