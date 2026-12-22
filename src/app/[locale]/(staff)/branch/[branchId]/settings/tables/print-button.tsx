"use client";

import { Printer } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";

export function PrintButton({ onPrint }: { onPrint: () => Promise<void> }) {
  const t = useTranslations("QrSheet");
  return (
    <Button className="h-9" onClick={() => {
        void onPrint().catch(() => {}); // 记不上只是清单少一个勾，不挡打印
        window.print();
      }}
    >
      <Printer aria-hidden />
      {t("print")}
    </Button>
  );
}
