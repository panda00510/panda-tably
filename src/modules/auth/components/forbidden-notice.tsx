import { Lock } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";
import { logoutAction } from "../actions";

/** 403 提示：proxy 改写到的 /forbidden 页面和 forbidden() 触发的界面共用。 */
export function ForbiddenNotice() {
  const t = useTranslations("Forbidden");
  return (
    <main className="flex flex-1 items-center justify-center p-6">
      <div className="w-full max-w-sm space-y-4">
        <div className="flex size-12 items-center justify-center rounded-2xl bg-muted text-muted-foreground">
          <Lock aria-hidden className="size-5" />
        </div>
        <h1 className="text-xl font-semibold tracking-tight">{t("title")}</h1>
        <p className="text-sm text-muted-foreground">{t("body")}</p>
        <div className="flex flex-wrap gap-2 pt-2">
          {/* 已登录访问 /login 会被 proxy 送回自己的工作台 */}
          <Button nativeButton={false} render={<Link href="/login" />} className="h-auto min-h-10 py-2 whitespace-normal">
            {t("back")}
          </Button>
          <form action={logoutAction}>
            <Button type="submit" variant="outline" className="h-auto min-h-10 py-2 whitespace-normal">
              {t("switch")}
            </Button>
          </form>
        </div>
      </div>
    </main>
  );
}
