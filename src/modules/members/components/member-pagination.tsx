import { ChevronLeft, ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";

/** 上一页 / 下一页，用普通链接（服务端分页）；搜索词保留在地址里。只有一页时不显示。 */
export function MemberPagination({ basePath, query, page, pageCount }: { basePath: string; query: string; page: number; pageCount: number }) {
  const t = useTranslations("Members");
  if (pageCount <= 1) return null;
  const href = (p: number) => {
    const params = new URLSearchParams();
    if (query) params.set("q", query);
    if (p > 1) params.set("page", String(p));
    const qs = params.toString();
    return qs ? `${basePath}?${qs}` : basePath;
  };
  return (
    <nav aria-label={t("pagination")} className="flex flex-wrap items-center justify-between gap-3">
      <p className="text-sm text-muted-foreground tabular-nums">{t("pageOf", { page, pageCount })}</p>
      <div className="flex flex-wrap items-center gap-2">
        {page > 1 ? (
          <Button variant="outline" className="h-9" nativeButton={false} render={<Link href={href(page - 1)} />}>
            <ChevronLeft aria-hidden />
            {t("prev")}
          </Button>
        ) : (
          <Button variant="outline" className="h-9" disabled>
            <ChevronLeft aria-hidden />
            {t("prev")}
          </Button>
        )}
        {page < pageCount ? (
          <Button variant="outline" className="h-9" nativeButton={false} render={<Link href={href(page + 1)} />}>
            {t("next")}
            <ChevronRight aria-hidden />
          </Button>
        ) : (
          <Button variant="outline" className="h-9" disabled>
            {t("next")}
            <ChevronRight aria-hidden />
          </Button>
        )}
      </div>
    </nav>
  );
}
