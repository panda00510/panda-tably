"use client";

import { useTranslations } from "next-intl";
import { useMemo, type ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { FloorBoard } from "@/modules/branch-tables/components";
import { BillPanel } from "@/modules/billing/components";
import { StaffOrderPicker, TableOrders, type StaffOrderActions, type TableOrdersActions } from "@/modules/qr-ordering/components";
import { floorApi } from "./floor-api";

/**
 * 桌态看板 + 结账面板 + 已点的菜。branch-tables 不认识 billing 和 qr-ordering（它们依赖 branch-tables，不能反过来），
 * 所以由 app 层把面板作为渲染函数注入看板。
 */
export function BranchFloor({
  ordersUrl,
  orderActions,
  addActions,
  ...props
}: Omit<ComponentProps<typeof FloorBoard>, "actions" | "renderBill" | "renderOrders" | "renderAdd"> & { ordersUrl: string; orderActions: TableOrdersActions; addActions: StaffOrderActions }) {
  const t = useTranslations("FloorBoard");
  // 结账面板按 actions 的引用决定要不要重读账单，所以不能每次渲染都新造。
  const { actions, billActions } = useMemo(() => floorApi(props.pollUrl), [props.pollUrl]);
  return (
    <FloorBoard
      {...props}
      actions={actions}
      renderBill={({ table, sessionId, onFloor, onDismiss }) => (
        <BillPanel sessionId={sessionId} tableCode={table.code} actions={billActions} onFloor={onFloor} onDismiss={onDismiss} />
      )}
      renderOrders={({ table, sessionId, show }) => (
        <TableOrders
          sessionId={sessionId}
          tableCode={table.code}
          pollUrl={`${ordersUrl}?session=${sessionId}`}
          actions={orderActions}
          footer={
            <div className="flex gap-2">
              <Button type="button" variant="ghost" className="h-11" onClick={() => show({ kind: "table", tableId: table.id })}>
                {t("back")}
              </Button>
              <Button type="button" variant="outline" className="h-11 flex-1" onClick={() => show({ kind: "add", tableId: table.id, sessionId })}>
                {t("addDishes")}
              </Button>
            </div>
          }
        />
      )}
      renderAdd={({ table, sessionId, show }) => (
        <StaffOrderPicker
          sessionId={sessionId}
          tableCode={table.code}
          submitUrl={ordersUrl}
          actions={addActions}
          onSent={() => show({ kind: "orders", tableId: table.id, sessionId })}
          onBack={() => show({ kind: "table", tableId: table.id })}
        />
      )}
    />
  );
}
