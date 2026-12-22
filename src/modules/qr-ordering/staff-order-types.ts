// 员工代点（D35）的数据形状。客户端组件可以直接导入。

export type StaffOrderItem = { itemId: number; options: Record<string, string[]>; quantity: number; note?: string };
export type StaffOrderInput = { items: StaffOrderItem[]; idempotencyKey: string };

export type StaffOrderResult =
  | { ok: true; seq: number; replayed: boolean }
  /** closed：这桌已结账或关台；not_found：不是本店的桌。 */
  | { ok: false; reason: "closed" | "not_found" | "invalid" }
  /** 有菜点不了（整单没下）：index 是提交时 items 里的下标。 */
  | { ok: false; reason: "unavailable"; bad: { index: number; why: "unavailable" | "soldOut" | "badOptions" }[] };
