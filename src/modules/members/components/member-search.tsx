"use client";

import { Search, X } from "lucide-react";
import Form from "next/form";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Link } from "@/i18n/navigation";

/**
 * 搜索框：GET 表单，查询写在地址 ?q= 里（可分享、可刷新，翻页时保留）。next/form 做客户端跳转，页面的 Suspense 骨架会接上。
 * 提交总是回到第 1 页（表单不带 page）。
 */
export function MemberSearch({ action, query }: { action: string; query: string }) {
  const t = useTranslations("Members");
  return (
    <Form action={action} role="search" className="flex w-full max-w-md items-center gap-2">
      <div className="relative min-w-0 flex-1">
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          // key：从地址栏换了查询词（点「清除」）时，输入框跟着重置
          key={query}
          name="q"
          type="search"
          defaultValue={query}
          maxLength={60}
          autoComplete="off"
          aria-label={t("searchLabel")}
          placeholder={t("searchPlaceholder")}
          className="h-9 pl-8"
        />
      </div>
      <Button type="submit" className="h-9">
        {t("search")}
      </Button>
      {query && (
        <Button type="button" variant="ghost" size="icon" nativeButton={false} render={<Link href={action} />} className="size-9 shrink-0" aria-label={t("clear")} title={t("clear")}>
          <X />
        </Button>
      )}
    </Form>
  );
}
