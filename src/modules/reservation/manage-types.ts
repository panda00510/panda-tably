// 预订管理（分店端）的共享类型和纯函数。不碰数据库，客户端组件可以相对路径直接导入。
import type { LocalizedText } from "@/i18n/localized-text";
import type { ReservationStatus } from "./schema";
import type { Timeline } from "./timeline-layout";
import type { Waitlist } from "./waitlist-types";

/** 提前多久可以让客人入座（再早请改约或换桌）。默认假设，见 ARCHITECTURE 第 26 节。 */
export const EARLY_SEAT_MINUTES = 60;
/** 过了预订开始时间多久算「迟到」（时间轴上标红）。「未到店」从开始时间起就能点；入座也不受它限制，直到预订的用餐时段结束。 */
export const LATE_AFTER_MINUTES = 15;

/** 员工看到的一行预订。时间一律是毫秒时间戳，能直接走 JSON 和 server action。 */
/** 哪类通知现在能真的发到客人手机上（D29）：发不出去时，面板要提醒员工打电话。 */
export type ReservationNotifies = { confirmed: boolean; rescheduled: boolean; cancelled: boolean };

export type ReservationView = {
  id: number;
  guestName: string;
  phone: string;
  partySize: number;
  startAt: number;
  endAt: number;
  status: ReservationStatus;
  locale: string;
  /** 食客填的备注（D8），没有为 null。 */
  note: string | null;
  /** 占的桌（已取消 / 未到店的是原来占的桌）；查不到为 null。 */
  table: { id: number; code: string } | null;
};

/** 操作被拒的原因。 */
export type ManageReason =
  | "not_found"
  /** 预订现在的状态不允许这个操作（例如已取消的还要改约），界面据此刷新。 */
  | "bad_state"
  /** 改约的新时间刚被别人订走，alternatives 是附近仍可订的起点。 */
  | "slot_taken"
  /** 新时间本来就不可订（不营业、不在时段格上、过去的时间）。 */
  | "slot_unavailable"
  /** 目标桌这个时段被别的预订占着。 */
  | "table_taken"
  | "table_too_small"
  /** 桌上还有客人没走 / 没清台，tableState 说明是哪种。 */
  | "table_in_use"
  /** 还没到可入座的时间，opensAt 是最早可入座的时间。 */
  | "too_early"
  /** 预订的用餐时段已经过去。 */
  | "too_late"
  /** 还没到预订开始时间，不能标未到店。 */
  | "not_started"
  /** 这条预订现在没有有效的占桌（数据异常）：请先改桌。 */
  | "no_table"
  /** 改人数：现在的桌坐不下，别的桌这个时段也都没有空位（D12）。 */
  | "party_no_table"
  /** 本店已停业，不能改时间。 */
  | "branch_closed"
  | "invalid";

/** server action 的返回：无论成败都带回当天最新的列表，界面直接用它覆盖乐观更新的结果。 */
export type ManageActionResult =
  | { ok: true; rows: ReservationView[] }
  | { ok: false; reason: ManageReason; alternatives?: number[]; tableState?: "dining" | "cleaning"; opensAt?: number; rows: ReservationView[] };

/** 改桌面板的候选桌（已排除容量不够和这个时段被占的）。 */
/** areaName 是多语言文本，由界面按当前语种显示（server action 里读不到当前语种）。 */
export type TableOption = { id: number; code: string; capacityMax: number; areaName: LocalizedText };

/** 员工填的预订信息（新建 / 修改共用）。phone 是员工输入的原样文本，服务端归一成 E.164。 */
export type ReservationDetails = { partySize: number; guestName: string; phone: string; note: string };

/** 改资料时连同打开面板时看到的值一起送上去，服务端只写改过的字段。 */
export type ReservationEdit = ReservationDetails & { opened?: ReservationDetails };

/** 员工代客订座的入参：详情 + 时间 + 通知语种 + 防连点的键（界面每次打开面板生成一个）。 */
export type StaffBookingInput = ReservationDetails & { startAt: number; locale: string; key: string; /** 时间轴上点了某张桌的空档：就订这张。 */ tableId?: number; /** 回信丢了、之后内容又改过的那几次用的键：订上过任何一个就不再订。 */ previousKeys?: string[] };

export type StaffBookingResult =
  | { ok: true; rows: ReservationView[] }
  | { ok: false; reason: "invalid"; field: "name" | "phone" | "note" | "party" | null; rows: ReservationView[] }
  | { ok: false; reason: "slot_taken"; alternatives: number[]; rows: ReservationView[] }
  | { ok: false; reason: "slot_unavailable"; rows: ReservationView[] }
  | { ok: false; reason: "already_booked" | "earlier_cancelled"; guestName: string; startAt: number; rows: ReservationView[] };

export type ReservationActions = {
  /** 员工代客订座（电话订座，D12）。 */
  create: (date: string, input: StaffBookingInput) => Promise<StaffBookingResult>;
  /** 改人数 / 姓名 / 电话 / 备注。 */
  update: (date: string, id: number, details: ReservationEdit) => Promise<ManageActionResult>;
  /** 新建面板：某天员工口径下某人数能订的起点（毫秒）。 */
  slotsForNew: (date: string, partySize: number) => Promise<number[]>;
  seat: (date: string, id: number) => Promise<ManageActionResult>;
  changeTime: (date: string, id: number, startAt: number) => Promise<ManageActionResult>;
  changeTable: (date: string, id: number, tableId: number) => Promise<ManageActionResult>;
  cancel: (date: string, id: number) => Promise<ManageActionResult>;
  noShow: (date: string, id: number) => Promise<ManageActionResult>;
  /** 改约面板：某天可改到的起点（已把这条预订自己的占用当作空的）。 */
  slotsFor: (id: number, date: string) => Promise<number[]>;
  /** 改桌面板：这条预订现在可以换到的桌。 */
  tablesFor: (id: number) => Promise<TableOption[]>;
  /** 「有没有位」：某营业日某人数能订的起点（毫秒）。 */
  room: (date: string, partySize: number) => Promise<number[]>;
};

/** 还能做的操作，界面和乐观更新共用。 */
export const isOpen = (r: Pick<ReservationView, "status">) => r.status === "confirmed";

/** 迟到：还没入座，且已经过了开始时间 + LATE_AFTER_MINUTES。 */
export const isLate = (r: Pick<ReservationView, "status" | "startAt">, now: number) =>
  r.status === "confirmed" && now >= r.startAt + LATE_AFTER_MINUTES * 60_000;

// ---------- 乐观更新（纯函数，返回新数组，找不到时原样返回） ----------

const patch = (rows: ReservationView[], id: number, f: (r: ReservationView) => ReservationView) => rows.map((r) => (r.id === id ? f(r) : r));

export const applyStatus = (rows: ReservationView[], id: number, status: ReservationStatus) => patch(rows, id, (r) => ({ ...r, status }));

export const applyTable = (rows: ReservationView[], id: number, table: { id: number; code: string }) => patch(rows, id, (r) => ({ ...r, table }));

/** 改信息（人数 / 姓名 / 电话 / 备注）：电话先按员工输入显示，真实列表回来后换成归一后的号码。 */
export const applyDetails = (rows: ReservationView[], id: number, d: ReservationDetails) =>
  patch(rows, id, (r) => ({ ...r, partySize: d.partySize, guestName: d.guestName, phone: d.phone, note: d.note === "" ? null : d.note }));

/** 改约：开始和结束一起挪（保持原来的时长）。换了日期的话这一行会从当天列表里消失，真实列表回来后对齐。 */
export const applyStart = (rows: ReservationView[], id: number, startAt: number) =>
  patch(rows, id, (r) => ({ ...r, startAt, endAt: startAt + (r.endAt - r.startAt) })).sort((a, b) => a.startAt - b.startAt || a.id - b.id);

/** 订座管理页会刷新的全部数据：页面首屏和轮询接口返回同一份。 */
export type ReservationBoardData = {
  /** 当前看的营业日。 */
  date: string;
  /** 当前的营业日（跨午夜时凌晨仍是昨天）。 */
  today: string;
  /** 门店本地的自然日：新订座的日期从这天起。 */
  calendarToday: string;
  /** 服务端的当前时间（毫秒）：界面的时钟跟着它走，不信平板自己的。 */
  now: number;
  rows: ReservationView[];
  timeline: Timeline;
  waitlist: Waitlist;
};
