"use client";

import { TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect } from "react";
import { EmptyState } from "@/components/empty-state";
import { Button } from "@/components/ui/button";

// 后台页面出错时的兜底：侧栏保持可用，内容区显示可重试的错误提示。
// 生产环境不会把服务端错误详情发到浏览器，只有 digest 编号，员工报给总部后可在服务器日志里对上。
export default function StaffError({ error, retry }: { error: unknown; retry: () => void }) {
  const t = useTranslations("StaffError");
  const digest = error instanceof Error && "digest" in error ? String(error.digest) : null;

  useEffect(() => console.error(error), [error]);

  return (
    <EmptyState
      icon={TriangleAlert}
      title={t("title")}
      description={digest ? t("body", { digest }) : t("bodyNoCode")}
      action={
        <Button onClick={() => retry()} className="h-9">
          {t("retry")}
        </Button>
      }
    />
  );
}
