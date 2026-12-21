"use client";

import type { ComponentProps } from "react";
import { FloorBoard } from "@/modules/branch-tables/components";
import { BillPanel } from "@/modules/billing/components";
import type { BillActions } from "@/modules/billing";

/**
 * 桌态看板 + 结账面板。branch-tables 不认识 billing（billing 依赖 qr-ordering 依赖 branch-tables，不能反过来），
 * 所以由 app 层把结账面板作为渲染函数注入看板。
 */
export function BranchFloor({ billActions, ...props }: Omit<ComponentProps<typeof FloorBoard>, "renderBill"> & { billActions: BillActions }) {
  return (
    <FloorBoard
      {...props}
      renderBill={({ table, sessionId, onFloor, onDismiss }) => (
        <BillPanel sessionId={sessionId} tableCode={table.code} actions={billActions} onFloor={onFloor} onDismiss={onDismiss} />
      )}
    />
  );
}
