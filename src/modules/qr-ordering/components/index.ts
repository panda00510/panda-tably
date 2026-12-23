// qr-ordering 模块的界面出口，只给页面用。
export { GuestOrdering } from "./guest-ordering";
export { GuestSkeleton } from "./guest-skeleton";
export { NotSeated } from "./not-seated";
export type { GuestActions } from "./guest-store";
export { KitchenBoard } from "./kitchen-board";
export { KitchenSkeleton } from "./kitchen-skeleton";
export type { KitchenActions } from "../kitchen-types";
export { TableOrders, type TableOrdersActions } from "./table-orders";
export { StaffOrderPicker, type StaffOrderActions } from "./staff-order";
export { newKey } from "./new-key";
