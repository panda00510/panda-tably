import { ArrowLeft, QrCode } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { localize } from "@/i18n/localized-text";
import { Link } from "@/i18n/navigation";
import { routing, type Locale } from "@/i18n/routing";
import { requireBranchAccess, requireRole } from "@/modules/auth";
import { getBranch } from "@/modules/branches";
import { listTables, renderQrSvg, svgDataUrl, tableGuestPath } from "@/modules/branch-tables";
import { markQrPrintedAction } from "@/app/[locale]/(staff)/_setup/actions";
import { guestBaseUrl } from "../guest-base";
import { PrintButton } from "../print-button";

type Props = PageProps<"/[locale]/branch/[branchId]/settings/tables/qr">;

export default function QrSheetPage(props: Props) {
  return (
    <Suspense fallback={<SheetSkeleton />}>
      <QrSheet {...props} />
    </Suspense>
  );
}

/** 二维码打印页：每张桌一张卡片（二维码 + 桌号 + 「扫码点单」），浏览器打印时侧栏和按钮自动隐藏。?table=<id> 只打印一张。 */
async function QrSheet({ params, searchParams }: Props) {
  const id = Number((await params).branchId);
  if (!Number.isSafeInteger(id) || id <= 0) notFound();
  await requireBranchAccess(id); // proxy 之外的第二道检查
  await requireRole("branch_manager");

  const only = Number((await searchParams).table);
  const [branch, all, locale, base] = await Promise.all([
    getBranch(id),
    listTables(id), // 默认不含已归档：归档的桌不能扫码
    getLocale(),
    guestBaseUrl(),
  ]);
  if (!branch) notFound();
  const t = await getTranslations("QrSheet");
  // 桌上的牌子面向食客：每个语种都印一行提示，不跟员工当前的界面语种走。
  const lines = await Promise.all(routing.locales.map(async (l) => (await getTranslations({ locale: l, namespace: "QrSheet" }))("scan")));

  const tables = Number.isSafeInteger(only) && only > 0 ? all.filter((x) => x.id === only) : all;
  const cards = await Promise.all(
    tables.map(async (x) => ({
      id: x.id,
      code: x.code,
      src: svgDataUrl(await renderQrSvg(base + tableGuestPath(x.qrToken))),
    })),
  );
  const branchName = localize(branch.name, locale as Locale);

  return (
    <div className="space-y-6">
      <div className="print:hidden">
        <PageHeader
          title={t("title")}
          description={t("description", { count: cards.length })}
          actions={
            <>
              <Button variant="outline" className="h-9" nativeButton={false} render={<Link href={`/branch/${id}/settings/tables`} />}>
                <ArrowLeft aria-hidden />
                {t("back")}
              </Button>
              {cards.length > 0 && <PrintButton onPrint={markQrPrintedAction.bind(null, id)} />}
            </>
          }
        />
      </div>

      {cards.length === 0 ? (
        <div className="print:hidden">
          <EmptyState
            icon={QrCode}
            title={t("empty")}
            description={t("emptyBody")}
            action={
              <Button className="h-9" nativeButton={false} render={<Link href={`/branch/${id}/settings/tables`} />}>
                {t("addTables")}
              </Button>
            }
          />
        </div>
      ) : (
        <ul className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3 print:grid-cols-2 print:gap-6">
          {cards.map((c) => (
            <li key={c.id} className="flex break-inside-avoid flex-col items-center gap-3 rounded-2xl border bg-card p-6 text-center">
              <p className="text-sm text-muted-foreground">{branchName}</p>
              {/* eslint-disable-next-line @next/next/no-img-element -- data URL，不走 next/image */}
              <img src={c.src} alt={t("qrAlt", { code: c.code })} className="size-48" />
              <p className="text-3xl font-bold tracking-tight">{c.code}</p>
              <div className="space-y-0.5 text-sm">
                {lines.map((line, i) => (
                  <p key={i}>{line}</p>
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function SheetSkeleton() {
  return (
    <div aria-busy className="space-y-6">
      <div className="space-y-2 border-b pb-5">
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-4 w-72 max-w-full" />
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-80 rounded-xl" />
        ))}
      </div>
    </div>
  );
}
