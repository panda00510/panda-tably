"use client";

import { Download, Printer, RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Link } from "@/i18n/navigation";
import { renderQrPng, renderQrSvg, svgDataUrl } from "../qr";

function save(href: string, filename: string) {
  const a = document.createElement("a");
  a.href = href;
  a.download = filename;
  a.click();
}

/** 一张桌的二维码：预览、链接、下载 SVG / PNG、打印、重新生成。 */
export function QrBlock({
  url,
  code,
  printHref,
  regenerating,
  onRegenerate,
}: {
  url: string;
  code: string;
  printHref: string;
  regenerating: boolean;
  onRegenerate: () => void;
}) {
  const t = useTranslations("TablesEditor");
  const [qr, setQr] = useState<{ url: string; svg: string } | "failed" | null>(null);
  const [confirming, setConfirming] = useState(false);
  const filename = `qr-${code.replace(/[^\w.-]+/g, "_")}`;

  // 重新生成后链接变了：异步画完再显示；期间显示骨架屏。
  useEffect(() => {
    let current = true;
    renderQrSvg(url).then(
      (svg) => current && setQr({ url, svg }),
      () => current && setQr("failed"),
    );
    return () => {
      current = false;
    };
  }, [url]);
  const ready = qr && qr !== "failed" && qr.url === url ? qr : null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
        {ready ? (
          // eslint-disable-next-line @next/next/no-img-element -- data URL，不走 next/image
          <img src={svgDataUrl(ready.svg)} alt={t("qrAlt", { code })} className="size-36 shrink-0 rounded-lg border bg-background p-1" />
        ) : qr === "failed" ? (
          <p role="alert" className="flex size-36 shrink-0 items-center justify-center rounded-lg border border-destructive/40 p-2 text-center text-sm text-destructive">
            {t("qrFailed")}
          </p>
        ) : (
          <Skeleton aria-busy className="size-36 shrink-0 rounded-lg" />
        )}
        <div className="min-w-0 basis-full space-y-1 sm:basis-48 sm:flex-1 xl:basis-full">
          <p className="text-xs text-muted-foreground">{t("qrLink")}</p>
          <p className="font-mono text-xs break-all select-all">{url}</p>
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          className="h-11"
          disabled={!ready}
          onClick={() => ready && save(svgDataUrl(ready.svg), `${filename}.svg`)}
        >
          <Download aria-hidden />
          SVG
        </Button>
        <Button
          variant="outline"
          className="h-11"
          disabled={!ready}
          onClick={() =>
            renderQrPng(url).then(
              (png) => save(png, `${filename}.png`),
              () => toast.error(t("qrFailed")),
            )
          }
        >
          <Download aria-hidden />
          PNG
        </Button>
        <Button variant="outline" className="h-11" nativeButton={false} render={<Link href={printHref} />}>
          <Printer aria-hidden />
          {t("print")}
        </Button>
      </div>

      {confirming ? (
        <div role="alert" className="space-y-2 rounded-lg bg-destructive/5 p-3">
          <p className="text-sm">{t("regenerateWarning")}</p>
          <div className="flex gap-2">
            <Button variant="ghost" className="h-11" onClick={() => setConfirming(false)}>
              {t("cancel")}
            </Button>
            <Button
              variant="destructive"
              className="h-11"
              disabled={regenerating}
              onClick={() => {
                setConfirming(false);
                onRegenerate();
              }}
            >
              {t("regenerateConfirm")}
            </Button>
          </div>
        </div>
      ) : (
        <Button variant="ghost" className="h-11 text-muted-foreground" onClick={() => setConfirming(true)} disabled={regenerating}>
          <RefreshCw aria-hidden />
          {t("regenerate")}
        </Button>
      )}
    </div>
  );
}
