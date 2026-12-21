import { Compass, SearchX } from "lucide-react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/empty-state";
import { buttonVariants } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";
import { cn } from "@/lib/utils";

/**
 * 404 页面。guest：食客看到的（订座确认链接写错 / 过期、乱输的地址），居中、留白、一个回到订座的大按钮；
 * staff：后台里的（门店编号不存在等），放在侧栏外壳里，用后台统一的空状态样式，回到自己的工作台。
 */
export function NotFoundView({ variant }: { variant: "guest" | "staff" }) {
  const t = useTranslations("NotFound");

  if (variant === "staff")
    return (
      <EmptyState
        icon={Compass}
        title={t("staff.title")}
        description={t("staff.body")}
        action={
          <Link href="/login" className={cn(buttonVariants(), "h-auto min-h-10 px-4 py-2 whitespace-normal")}>
            {t("staff.back")}
          </Link>
        }
      />
    );

  return (
    <div className="mx-auto flex max-w-md flex-col items-center px-6 py-16 text-center sm:py-24">
      <div className="flex size-16 items-center justify-center rounded-3xl bg-brand-soft text-brand">
        <SearchX aria-hidden className="size-8" />
      </div>
      <h1 className="mt-6 text-xl font-semibold tracking-tight text-balance">{t("guest.title")}</h1>
      <p className="mt-2 text-muted-foreground text-pretty">{t("guest.body")}</p>
      <Link href="/book" className={cn(buttonVariants({ size: "lg" }), "mt-7 h-auto min-h-12 max-w-full rounded-xl px-6 py-2 text-base whitespace-normal")}>
        {t("guest.cta")}
      </Link>
    </div>
  );
}
