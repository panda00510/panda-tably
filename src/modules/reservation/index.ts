// reservation 模块对外出口：订座规则、可订时段（M3.1）、创建预订（M3.2）。
export {
  getAvailableSlots,
  type AvailabilityInput,
  type BookableTable,
  type BookingRules,
  type TableBlock,
} from "./availability";
export { bookingRulesSchema, DEFAULT_BOOKING_RULES, RULE_FIELDS, RULE_LIMITS, type BookingRulesInput, type RuleField } from "./rules";
export { getBookingRules, getBranchAvailability, updateBookingRules } from "./service";
export {
  createReservation,
  createReservationByStaff,
  confirmationUrl,
  createReservationInput,
  NOTE_MAX,
  LIMITS as RESERVATION_LIMITS,
  type CreateReservationResult,
  type Reservation,
} from "./create";
export { getNextAvailableDates } from "./next-dates";
export { normalizePhone } from "./phone";
export { checkPublicLookup, findCodeByIdempotencyKey, getReservationByPublicCode, isPublicCode, PUBLIC_CODE_PATTERN, type PublicReservation } from "./public";
export { RESERVATION_STATUSES, type ReservationStatus } from "./schema";
// 客人自助取消 / 改时间（D28）和日历文件。
export { cancelByGuest, changeTimeByGuest, getGuestChangeSlots, type GuestResult } from "./guest";
export { MAX_GUEST_CHANGES } from "./rules";
export { buildIcs, type IcsEvent } from "./ics";
// 分店端预订管理（M3.5）。
export {
  cancelReservation,
  changeReservationTable,
  changeReservationTime,
  completeEndedSeatedReservations,
  completeReservationForSession,
  getRescheduleSlots,
  getStaffBookingSlots,
  getStaffFloor,
  getTableOptions,
  listReservations,
  listReservationsOnDate,
  markNoShow,
  reservationEditInput,
  seatReservation,
  updateReservationDetails,
  updateTableGuarded,
  type ManageResult,
} from "./manage";
export {
  applyStart,
  applyStatus,
  applyTable,
  EARLY_SEAT_MINUTES,
  isLate,
  isOpen,
  LATE_AFTER_MINUTES,
  type ManageActionResult,
  type ManageReason,
  type ReservationActions,
  type ReservationBoardData,
  type ReservationDetails,
  type ReservationEdit,
  type ReservationNotifies,
  type ReservationView,
  type StaffBookingInput,
  type StaffBookingResult,
  type TableOption,
} from "./manage-types";
// 会员到店记录（M5.1）：统计由预订现算，members 模块只存身份。
export {
  getMemberHistory,
  getReservationStatsByPhones,
  HISTORY_LIMIT,
  type MemberHistory,
  type MemberVisit,
  type VisitStats,
} from "./member-history";
// 经营统计（M5.2）：订座计数按门店 / 日。
export { getBookingStatsByBranchDay, type DailyBookings } from "./stats";
// 个人数据匿名化（M6.3）：清掉某个手机号名下预订上的姓名 / 电话 / 备注，有进行中的预订则拒绝。
export { anonymiseReservationsByPhone, type ScrubResult } from "./anonymise";
export { lockPhone } from "./phone-lock";
// 现场候位（D33）、时间轴和营业日（M7.5）。
export { addToWaitlist, anonymiseWaitlistByPhone, getWaitlist, leaveWaitlist, purgeWaitlists, seatFromWaitlist, waitInput } from "./waitlist";
export {
  fittingFree,
  quoteWait,
  suggestSeats,
  tableOutlook,
  type Waitlist,
  type WaitlistActions,
  type WaitInput,
  type WaitReason,
  type WaitResult,
  type WaitTable,
} from "./waitlist-types";
export { WAITLIST_STATUSES, type WaitStatus } from "./schema";
export { currentBusinessDate } from "./business-day";
export { getTimeline } from "./timeline";
export { getReservationBoard } from "./board-data";
export type { Timeline } from "./timeline-layout";
// 改营业时间 / 停业前查受影响的预订（D40）。
export { saveUnlessBookingsLost, type HoursChange } from "./hours-impact";
