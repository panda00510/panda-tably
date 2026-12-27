// qr-ordering 模块的逻辑出口：桌台会话（M4.2）、共享购物车和下单批次（M4.3）。
export { floorActionError, runFloorAction } from "./api";
export {
  BlockNotUsableError,
  clearSession,
  closeSession,
  extendSession,
  getFloor,
  listEndedSessionIds,
  listLiveSessions,
  lockSession,
  moveSession,
  openTable,
  openTableInput,
  setTableActiveGuarded,
  SessionNotFoundError,
  SessionStateError,
  StayTooLongError,
  TableBookedError,
  TableInUseError,
  type TableSession,
} from "./service";
export { SESSION_STATUSES, type SessionStatus } from "./schema";
export {
  addCartLine,
  addLineInput,
  CartFullError,
  changeCartLineQuantity,
  getCart,
  getOpenSession,
  getOrderingSessionByToken,
  ItemUnavailableError,
  listOrders,
  MAX_CART_LINES,
  SessionClosedError,
  setCartLineQuantity,
  submitCart,
  type Cart,
  type CartLineView,
  type SubmitResult,
} from "./cart";
export type { OptionSelection, OrderedOption } from "./schema";
// 出单列表（M4.5）。
export { acknowledgeCancellations, listKitchenTickets, listUnservedBatches, markBatchServed, markLineServed, undoBatchServed, undoLineServed, type KitchenOpResult } from "./kitchen";
// 退菜（D34）。写记录必须和未付账单在同一事务里重算，所以对外的入口是 billing 的 cancelDish。
export { cancelInput, cancelOrderLine, type CancelActor, type CancelLineResult } from "./cancel";
export { CANCEL_NOTE_MAX, CANCEL_REASONS, type CancelDishResult, type CancelFailReason, type CancelInput, type CancelReason, type StaffOrder, type StaffOrderLine, type StaffOrdersView } from "./cancel-types";
export { listStaffOrders } from "./staff-orders";
export {
  LATE_AFTER_MINUTES,
  RECENT_SERVED_MINUTES,
  WARN_AFTER_MINUTES,
  type KitchenActionResult,
  type KitchenFailReason,
  type KitchenLine,
  type KitchenState,
  type KitchenTicket,
} from "./kitchen-types";
// 食客扫码点单（M4.4）：公开入口，用 token 重新解析会话、限流、翻译业务错误。界面在 ./components。
export {
  getGuestMenu,
  getGuestState,
  guestAddLine,
  guestLimit,
  guestPoll,
  guestChangeQuantity,
  guestSetQuantity,
  guestSubmit,
  guestRequest,
  getEndedVisit,
  isGuestToken,
  withGuestSession,
  type GuestLimitKind,
} from "./guest";
export type {
  AddLineInput,
  GuestAddResult,
  GuestCart,
  GuestCategory,
  GuestDish,
  GuestFailure,
  GuestOrder,
  GuestRequestResult,
  GuestSetQuantityResult,
  GuestState,
  GuestSubmitResult,
  SubmitInput,
} from "./guest-types";
// 桌边请求（D31）：员工端处理。客人端走上面的 guestRequest。
export { resolveRequest, setServiceRequest } from "./requests";
// 经营统计（M5.2）：开台数与到店人数按门店 / 日。
export { getDishSales, getSessionStatsByBranchDay, listCancellations, listClosedSessionIds, type CancelledDish, type DailySessions, type DishSales } from "./stats";
// 员工代点（D35）。
export { staffOrderInput, submitStaffOrder } from "./staff-order";
export type { StaffOrderInput, StaffOrderItem, StaffOrderResult } from "./staff-order-types";
