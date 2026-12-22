"use client";

import { useTranslations } from "next-intl";
import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { FloorBoard } from "@/modules/branch-tables/components";
import { BillPanel } from "@/modules/billing/components";
import type { BillActions } from "@/modules/billing";
import { TableOrders, type TableOrdersActions } from "@/modules/qr-ordering/components";

/**
 * 桌态看板 + 结账面板 + 已点的菜。branch-tables 不认识 billing 和 qr-ordering（它们依赖 branch-tables，不能反过来），
 * 所以由 app 层把面板作为渲染函数注入看板。
 */
export function BranchFloor({
  billActions,
  orderActions,
  ...props
}: Omit<ComponentProps<typeof FloorBoard>, "renderBill" | "renderOrders"> & { billActions: BillActions; orderActions: TableOrdersActions }) {
  const t = useTranslations("FloorBoard");
  return (
    <FloorBoard
      {...props}
      renderBill={({ table, sessionId, onFloor, onDismiss }) => (
        <BillPanel sessionId={sessionId} tableCode={table.code} actions={billActions} onFloor={onFloor} onDismiss={onDismiss} />
      )}
      renderOrders={({ table, sessionId, show }) => (
        <TableOrders
          sessionId={sessionId}
          tableCode={table.code}
          actions={orderActions}
          footer={
            <Button type="button" variant="ghost" className="h-11" onClick={() => show({ kind: "table", tableId: table.id })}>
              {t("back")}
            </Button>
          }
        />
      )}
    />
  );
}
