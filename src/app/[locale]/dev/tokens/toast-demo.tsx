"use client";

import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

// 预览用：成功 / 失败提示的样子。真实页面里 server action 返回结果后调用 toast.success / toast.error。
export function ToastDemo() {
  const t = useTranslations("DevTokens");
  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" onClick={() => toast.success(t("toastSaved"))}>
        {t("toastSuccess")}
      </Button>
      <Button variant="outline" onClick={() => toast.error(t("toastFailed"))}>
        {t("toastError")}
      </Button>
    </div>
  );
}
