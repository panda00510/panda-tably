"use client";

import { ChevronDown, Download } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EXPORT_KINDS, exportHref, type ExportKind } from "./export-href";

/** 看板标题栏的「导出」菜单：三份 CSV，范围就是页面上当前选的日期范围。菜单项是普通下载链接（地址里没有任何个人信息）。 */
export function ExportMenu({ range }: { range: { preset: string; from: string; to: string } }) {
  const t = useTranslations("Dashboard.export");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button variant="outline" className="h-9" />} aria-label={t("menuLabel")} title={t("menuLabel")}>
        <Download aria-hidden />
        {t("menu")}
        <ChevronDown aria-hidden className="size-3.5 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t("heading")}</DropdownMenuLabel>
          {EXPORT_KINDS.map((kind: ExportKind) => (
            <DropdownMenuItem key={kind} render={<a href={exportHref(kind, range)} download />} className="h-auto flex-col items-start gap-0 py-2">
              <span className="font-medium">{t(kind)}</span>
              <span className="text-xs text-muted-foreground">{t(`${kind}Hint`)}</span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
        <p className="px-1.5 pt-1.5 pb-1 text-xs text-muted-foreground">{t("note")}</p>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
