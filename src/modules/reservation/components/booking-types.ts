// 食客订座页客户端与 server action 之间传的数据（都是可序列化的纯数据，时刻用 ISO 字符串）。

export type BookingSubmit = {
  slug: string;
  startAt: string;
  partySize: number;
  guestName: string;
  phone: string;
  /** 备注（儿童椅、过敏等），选填，最长 200 字（D8）。 */
  note?: string;
  locale: string;
  idempotencyKey: string;
};

/** 票面内容。确认页（/book/r/<code>）不返回手机号：公开链接上只有食客自己填的姓名、人数、备注。 */
export type BookedReservation = { startAt: string; endAt: string; partySize: number; guestName: string; note: string | null };

export type BookingResult =
  /** code：预订的公开编号，成功后跳到 /book/r/<code>（D19）。 */
  | { ok: true; code: string; reservation: BookedReservation }
  | { ok: false; reason: "invalid"; field: "name" | "phone" | "note" | null }
  | { ok: false; reason: "slot_taken"; alternatives: string[] }
  | { ok: false; reason: "slot_unavailable" | "phone_limit" | "idempotency_conflict" }
  | { ok: false; reason: "rate_limited"; retryAfterSeconds: number };

/** GET /api/book/<slug>/slots 的返回：可订起点（ISO）；当天没有时附带后面几个有空位的日期。 */
export type SlotsResponse = { slots: string[]; nextDates: string[] };

/** 页面给订座组件的门店信息（名称、地址已按当前语种取好）。 */
export type BookingBranch = {
  slug: string;
  name: string;
  address: string;
  phone: string | null;
  timeZone: string;
};

export type BookingLimits = { minParty: number; maxParty: number; maxDaysAhead: number };
