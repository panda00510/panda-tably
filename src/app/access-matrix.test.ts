import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { sql, type SQL } from "drizzle-orm";
import { NextRequest } from "next/server";
import { Client } from "pg";
import { isValidElement } from "react";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { db, pool } from "@/lib/db";
import { zonedParts } from "@/lib/time";
import { createStaff, SESSION_COOKIE } from "@/modules/auth";
import { login } from "@/modules/auth/service"; // eslint-disable-line no-restricted-imports -- 要拿到真的会话 token
import { seedDefaultTaxRules } from "@/modules/billing";
import { createArea, createTable } from "@/modules/branch-tables";
import { createBranch, replaceWeeklyHours } from "@/modules/branches";
import { createCategory, createItem } from "@/modules/hq-menu";
import { addCartLine, openTable, submitCart } from "@/modules/qr-ordering";
import { addToWaitlist, createReservation } from "@/modules/reservation";

/*
 * 权限矩阵（M8.5）。页面、接口、server action 从文件系统里找出来，和下面的 ENTRIES 表一一对应：
 * 新加一个而没登记，这个测试就失败。登录态走真的会话和真的鉴权代码，只把 next/headers、next/cache、next-intl 换成替身。
 *
 * 加一条：action / route 在 ENTRIES 里写级别和一组用本店（a）对象的参数；收对象 id 的再写 foreign——
 * 用本店 id 配外店（b）对象，必须被拒且外店数据一个字节不变。页面只写级别。
 */

// ---------- 级别表：每种级别对每种调用者的结果 ----------

const CALLERS = ["anon", "staff", "manager", "hq", "otherStaff", "otherManager", "disabled"] as const;
type Caller = (typeof CALLERS)[number];
/** ok 进得去；login 要求登录（401）；403 没有权限；refused 过了角色这一关、但被业务规则拒绝。 */
type Outcome = "ok" | "login" | "403" | "refused";

// prettier-ignore
const LEVELS = {
  //               匿名     本店员工  本店经理  总部    外店员工  外店经理    停用账号
  public:        ["ok",    "ok",    "ok",    "ok",   "ok",    "ok",      "ok"   ],
  branch:        ["login", "ok",    "ok",    "ok",   "403",   "403",     "login"],
  branchManager: ["login", "403",   "ok",    "ok",   "403",   "403",     "login"],
  hq:            ["login", "403",   "403",   "ok",   "403",   "403",     "login"],
  staffAdmin:    ["login", "403",   "ok",    "ok",   "403",   "refused", "login"], // 经理只管得了本店的员工账号
} as const satisfies Record<string, readonly Outcome[]>;
type Level = keyof typeof LEVELS;
const expected = (level: Level, caller: Caller): Outcome => LEVELS[level][CALLERS.indexOf(caller)]!;

// ---------- 入口表 ----------

type Call = (fx: Fixtures) => unknown[];
/** allowed：放行的调用者看到的结果，默认 ok。 */
type Entry = { level: Level; args?: Call; /** 同一个入口的其他合法参数（一个路由接几种操作时）。 */ more?: Call[]; foreign?: Call[]; allowed?: Outcome };

const form = (values: Record<string, string>) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(values)) data.set(k, v);
  return data;
};
const png = () => ({ method: "POST", headers: { "content-type": "image/png", "content-length": "3" }, body: "abc" });
const req = (path: string, init?: RequestInit) => new Request(`http://test${path}`, init);
const at = (params: Record<string, string>) => ({ params: Promise.resolve(params) });
const json = (body: unknown) => req("/x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

/** 食客写接口的一次合法请求。 */
const guestOp = (op: string, body: (f: Fixtures) => object): Call => (f) => [json({ sessionKey: f.a.guestKey, ...body(f) }), at({ token: f.a.token, op })];

/** 看板操作接口的一次请求（本店地址，请求体里的对象 id 可以换成外店的）。 */
const floorOp = (op: string, body: (f: Fixtures) => object): Call => (f) => [json(body(f)), at({ branchId: String(f.a.id), op })];
/** 出单页操作接口的一次请求；foreign 版用本店地址配外店的订单行 / 批次。 */
const kitchenCall = (op: string, id: number, branchId: number) => [json({ op, id, ...(op === "acknowledge" ? { upTo: 2_147_483_647 } : {}) }), at({ branchId: String(branchId) })];
const kitchenOp = (op: string, pick: (s: Side) => number): Call => (f) => kitchenCall(op, pick(f.a), f.a.id);
const foreignKitchenOp = (op: string, pick: (s: Side) => number): Call => (f) => kitchenCall(op, pick(f.b), f.a.id);

const BRANCH = "app/[locale]/(staff)/branch/[branchId]";
const HQ = "app/[locale]/(staff)/hq";

const bId = (pick: (b: Side) => number, rest: unknown[] = []) => (f: Fixtures) => [f.a.id, pick(f.b), ...rest];
/** 预订类 action 的第二个参数是当前日期（界面要带回那天的列表）。 */
const bResv = (rest: (f: Fixtures) => unknown[] = () => []) => (f: Fixtures) => [f.a.id, f.date, f.b.reservationId, ...rest(f)];

const rules = { slotMinutes: 30, durationMinutes: 90, minLeadMinutes: 60, maxDaysAhead: 30, minParty: 1, maxParty: 10, turnoverMinutes: 10 };
const booking = (f: Fixtures, tableId: number) => ({ startAt: Date.parse(`${f.date}T13:00:00+08:00`), partySize: 2, guestName: "Matrix", phone: "+6581230000", note: "", locale: "en", key: `mx-${f.suffix}-${tableId}`, tableId });
const tableInput = (areaId: number, code: string) => ({ areaId, code, capacityMin: 1, capacityMax: 4 });
const details = { partySize: 2, guestName: "Changed", phone: "+6581230001", note: "" };

// prettier-ignore
const ENTRIES: Record<string, Entry> = {
  // ----- 页面（级别同时用来核对 proxy 和页面自己的检查）-----
  "page /":                                   { level: "public" },
  "page /login":                              { level: "public" },
  "page /forbidden":                          { level: "public" }, // 本身就是 403 页
  "page /[...rest]":                          { level: "public" }, // 404
  "page /dev/tokens":                         { level: "public" }, // 生产环境 404
  "page /book":                               { level: "public" },
  "page /book/[slug]":                        { level: "public" },
  "page /book/r/[code]":                      { level: "public" }, // 不可猜的编号即凭证
  "page /t/[token]":                          { level: "public" }, // 桌码即凭证
  "page /branch/[branchId]":                  { level: "branch" },
  "page /branch/[branchId]/closing":          { level: "branchManager" },
  "page /branch/[branchId]/kitchen":          { level: "branch" },
  "page /branch/[branchId]/menu":             { level: "branch" },
  "page /branch/[branchId]/reservations":     { level: "branch" },
  "page /branch/[branchId]/settings/booking-rules": { level: "branchManager" },
  "page /branch/[branchId]/settings/hours":   { level: "branchManager" },
  "page /branch/[branchId]/settings/setup":   { level: "branchManager" },
  "page /branch/[branchId]/settings/special-dates": { level: "branchManager" },
  "page /branch/[branchId]/settings/staff":   { level: "branchManager" },
  "page /branch/[branchId]/settings/tables":  { level: "branchManager" },
  "page /branch/[branchId]/settings/tables/qr": { level: "branchManager" },
  "page /branch/[branchId]/settings/tax":     { level: "branchManager" },
  "page /hq":                                 { level: "hq" },
  "page /hq/branches":                        { level: "hq" },
  "page /hq/branches/new":                    { level: "hq" },
  "page /hq/branches/[branchId]":             { level: "hq" },
  "page /hq/members":                         { level: "hq" },
  "page /hq/members/[memberId]":              { level: "hq" },
  "page /hq/menu":                            { level: "hq" },
  "page /hq/menu/items/new":                  { level: "hq" },
  "page /hq/menu/items/[itemId]":             { level: "hq" },
  "page /hq/staff":                           { level: "hq" },

  // ----- 接口（route handler）-----
  "GET /api/health":                          { level: "public", args: () => [] },
  "GET /api/book/[slug]/slots":               { level: "public", args: (f) => [req(`/x?date=${f.date}&party=2`), at({ slug: f.a.slug })] },
  "GET /api/book/r/[code]/calendar":          { level: "public", args: (f) => [req("/x"), at({ code: f.a.code })] },
  "GET /api/book/[slug]/reservations":        { level: "public", args: (f) => [req(`/x?key=mxg-${f.a.id}`), at({ slug: f.a.slug })] },
  "POST /api/book/[slug]/reservations":       { level: "public", args: (f) => [json({ startAt: `${f.date}T12:00:00+08:00`, partySize: 2, guestName: "Matrix", phone: "+6583330000", note: "", locale: "en", idempotencyKey: `mxg-${f.a.id}` }), at({ slug: f.a.slug })] },
  "POST /api/book/r/[code]/cancel":           { level: "public", args: () => [json({}), at({ code: "0".repeat(24) })] },
  "POST /api/book/r/[code]/time":             { level: "public", args: (f) => [json({ startAt: `${f.date}T20:00:00+08:00` }), at({ code: f.a.code })] },
  "GET /api/t/[token]/state":                 { level: "public", args: (f) => [req("/x"), at({ token: f.a.token })] },
  "GET /api/t/[token]/quote":                 { level: "public", args: (f) => [req("/x?cents=100"), at({ token: f.a.token })] },
  "GET /api/t/[token]/receipt":               { level: "public", args: (f) => [req("/x"), at({ token: f.a.token })] },
  "POST /api/t/[token]/[op]":                 { level: "public", args: guestOp("add", (f) => ({ input: { itemId: f.itemId, options: {}, quantity: 1, note: "n", clientKey: `mxg-line-${f.a.id}` } })), more: [
    guestOp("set-quantity", (f) => ({ lineId: f.a.cartLineId, quantity: 2 })),
    guestOp("change-quantity", (f) => ({ lineId: f.a.cartLineId, delta: 1, changeKey: `mxg-change-${f.a.id}` })),
    guestOp("submit", (f) => ({ input: { expectedVersion: 0, idempotencyKey: `mxg-submit-${f.a.id}` } })),
    guestOp("service", (f) => ({ kind: "help", on: true, clientId: `mxg-phone-${f.a.id}`, seq: 1 })),
  ] },
  "GET /media/[hash]":                        { level: "public", args: () => [req("/x"), at({ hash: "0".repeat(64) })] },
  "GET /api/notifications/whatsapp/status":   { level: "public", args: () => [req("/x")] }, // 握手：自己的密钥
  "POST /api/notifications/whatsapp/status":  { level: "public", args: () => [req("/x", { method: "POST", body: "{}" })] }, // 签名校验
  "GET /api/branch/[branchId]/floor":         { level: "branch", args: (f) => [req("/x"), at({ branchId: String(f.a.id) })] },
  "GET /api/branch/[branchId]/kitchen":       { level: "branch", args: (f) => [req("/x"), at({ branchId: String(f.a.id) })] },
  "POST /api/branch/[branchId]/kitchen":      { level: "branch", args: kitchenOp("markServed", (s) => s.batchId), more: [
    kitchenOp("undo", (s) => s.batchId),
    kitchenOp("serveLine", (s) => s.orderLineId),
    kitchenOp("undoLine", (s) => s.orderLineId),
    kitchenOp("acknowledge", (s) => s.orderLineId),
  ], foreign: [
    foreignKitchenOp("markServed", (s) => s.batchId),
    foreignKitchenOp("undo", (s) => s.batchId),
    foreignKitchenOp("serveLine", (s) => s.orderLineId),
    foreignKitchenOp("undoLine", (s) => s.orderLineId),
    foreignKitchenOp("acknowledge", (s) => s.orderLineId),
  ] },
  "GET /api/branch/[branchId]/reservations":  { level: "branch", args: (f) => [req(`/x?date=${f.date}`), at({ branchId: String(f.a.id) })] },
  "GET /api/branch/[branchId]/orders":        { level: "branch", args: (f) => [req(`/x?session=${f.a.sessionId}`), at({ branchId: String(f.a.id) })], foreign: [(f) => [req(`/x?session=${f.b.sessionId}`), at({ branchId: String(f.a.id) })]] },
  "POST /api/branch/[branchId]/floor/[op]":   { level: "branch", args: floorOp("open", (f) => ({ tableId: f.a.spare, partySize: 2, durationMinutes: 60, requestKey: `mx-open-${f.suffix}` })), more: [
    floorOp("seat", (f) => ({ reservationId: f.a.reservationId })),
    floorOp("move", (f) => ({ sessionId: f.a.sessionId, toTableId: f.a.spare, fromTableId: f.a.spare })),
    floorOp("close", (f) => ({ sessionId: f.a.sessionId })),
    floorOp("extend", (f) => ({ sessionId: f.a.sessionId, expectedEndAt: 0 })),
    floorOp("clear", (f) => ({ sessionId: f.a.sessionId })),
    floorOp("resolve", (f) => ({ requestId: f.a.requestId })),
    floorOp("bill", (f) => ({ sessionId: f.a.sessionId })),
    floorOp("pay", (f) => ({ sessionId: f.a.sessionId, method: "cash", expectedTotalCents: 0, confirmUnserved: true })),
  ], foreign: [
    floorOp("open", (f) => ({ tableId: f.b.spare, partySize: 2, durationMinutes: 60, requestKey: `mx-foreign-${f.suffix}` })),
    floorOp("seat", (f) => ({ reservationId: f.b.reservationId })),
    floorOp("move", (f) => ({ sessionId: f.b.sessionId, toTableId: 1, fromTableId: 1 })),
    floorOp("move", (f) => ({ sessionId: f.a.sessionId, toTableId: f.b.spare, fromTableId: f.a.spare })),
    floorOp("close", (f) => ({ sessionId: f.b.sessionId, force: true, confirmUnserved: true })),
    floorOp("extend", (f) => ({ sessionId: f.b.sessionId, expectedEndAt: 0 })),
    floorOp("clear", (f) => ({ sessionId: f.b.sessionId })),
    floorOp("resolve", (f) => ({ requestId: f.b.requestId })),
    floorOp("bill", (f) => ({ sessionId: f.b.sessionId })),
    floorOp("pay", (f) => ({ sessionId: f.b.sessionId, method: "cash", expectedTotalCents: 0, confirmUnserved: true })),
    floorOp("pay", (f) => ({ sessionId: f.b.sessionId, method: "cash", expectedTotalCents: 0, confirmUnserved: false })),
  ] },
  "POST /api/branch/[branchId]/orders":       { level: "branch", args: (f) => [json({ sessionId: f.a.sessionId, ...staffOrder(f) }), at({ branchId: String(f.a.id) })], foreign: [(f) => [json({ sessionId: f.b.sessionId, items: [{ itemId: f.itemId, options: {}, quantity: 1 }], idempotencyKey: "mx-foreign-order" }), at({ branchId: String(f.a.id) })]] },
  "GET /(staff)/hq/export":                   { level: "hq", args: () => [req("/x?kind=daily"), at({ locale: "en" })] },
  "GET /(staff)/branch/[branchId]/closing/export": { level: "branchManager", args: (f) => [req("/x?date=2026-01-02"), at({ locale: "en", branchId: String(f.a.id) })] },
  "POST /api/media":                          { level: "hq", args: () => [req("/x", png())] },

  // ----- 食客和登录的 action（公开；凭证是桌码 / 预订编号，在各自模块测）-----
  "modules/auth/actions#loginAction":         { level: "public", args: () => [{}, form({ email: "nobody@matrix.test", password: "x" })] },
  "modules/auth/actions#logoutAction":        { level: "public", args: () => [], allowed: "login" }, // 退出后送回登录页
  "modules/auth/actions#saveMyLocaleAction":  { level: "public", args: () => ["en"] }, // 未登录什么都不做
  "app/[locale]/book/actions#myBookingsAction":           { level: "public", args: (f) => [[f.a.code]] },
  "app/[locale]/book/r/[code]/actions#changeSlotsAction":    { level: "public", args: (f) => [f.a.code, f.date] },

  // ----- 现场 -----
  // 已出的菜普通员工退不了（要经理）：和「谁进得去」无关，在 orders-actions.test.ts 测。
  [`${BRANCH}/actions#cancelDishAction`]:       { level: "branch", args: (f) => [f.a.id, f.a.sessionId, cancel(f, f.a)], foreign: [(f) => [f.a.id, f.b.sessionId, cancel(f, f.b)], (f) => [f.a.id, f.a.sessionId, cancel(f, f.b)]] },
  [`${BRANCH}/actions#loadStaffMenuAction`]:    { level: "branch", args: (f) => [f.a.id] },
  [`${BRANCH}/menu/actions#setSoldOutAction`]:    { level: "branch", args: (f) => [f.a.id, f.itemId, true] },
  [`${BRANCH}/menu/actions#setOnMenuAction`]:     { level: "branchManager", args: (f) => [f.a.id, f.itemId, false] },

  // ----- 日结 -----
  [`${BRANCH}/closing/actions#correctPaymentMethodAction`]: { level: "branchManager", args: (f) => [f.a.id, f.a.billId, fix(f)], foreign: [(f) => [f.a.id, f.b.billId, fix(f)]] },

  // ----- 预订与候位 -----
  [`${BRANCH}/reservations/actions#seatAction`]:              { level: "branch", args: (f) => [f.a.id, f.date, f.a.reservationId], foreign: [bResv()] },
  [`${BRANCH}/reservations/actions#changeTimeAction`]:        { level: "branch", args: (f) => [f.a.id, f.date, f.a.reservationId, booking(f, 0).startAt], foreign: [bResv((f) => [booking(f, 0).startAt])] },
  [`${BRANCH}/reservations/actions#changeTableAction`]:       { level: "branch", args: (f) => [f.a.id, f.date, f.a.reservationId, f.a.spare], foreign: [bResv((f) => [f.a.spare]), (f) => [f.a.id, f.date, f.a.reservationId, f.b.spare]] },
  [`${BRANCH}/reservations/actions#cancelAction`]:            { level: "branch", args: (f) => [f.a.id, f.date, f.a.reservationId], foreign: [bResv()] },
  [`${BRANCH}/reservations/actions#noShowAction`]:            { level: "branch", args: (f) => [f.a.id, f.date, f.a.reservationId], foreign: [bResv()] },
  [`${BRANCH}/reservations/actions#updateDetailsAction`]:     { level: "branch", args: (f) => [f.a.id, f.date, f.a.reservationId, details], foreign: [bResv(() => [details])] },
  [`${BRANCH}/reservations/actions#createReservationAction`]: { level: "branch", args: (f) => [f.a.id, f.date, booking(f, f.a.spare)], foreign: [(f) => [f.a.id, f.date, booking(f, f.b.spare)]] },
  [`${BRANCH}/reservations/actions#slotsForNewAction`]:       { level: "branch", args: (f) => [f.a.id, f.date, 2] },
  [`${BRANCH}/reservations/actions#slotsForAction`]:          { level: "branch", args: (f) => [f.a.id, f.a.reservationId, f.date], foreign: [bId((b) => b.reservationId, [])] },
  [`${BRANCH}/reservations/actions#tablesForAction`]:         { level: "branch", args: (f) => [f.a.id, f.a.reservationId], foreign: [bId((b) => b.reservationId)] },
  [`${BRANCH}/reservations/actions#roomAction`]:              { level: "branch", args: (f) => [f.a.id, f.date, 2] },
  [`${BRANCH}/reservations/actions#addWaitAction`]:           { level: "branch", args: (f) => [f.a.id, { name: "Matrix", partySize: 2, phone: "", note: "", key: `mxw-${f.suffix}` }] },
  [`${BRANCH}/reservations/actions#seatWaitAction`]:          { level: "branch", args: (f) => [f.a.id, f.a.waitId, f.a.spare, null], foreign: [(f) => [f.a.id, f.b.waitId, f.a.spare, null], (f) => [f.a.id, f.a.waitId, f.b.spare, null]] },
  [`${BRANCH}/reservations/actions#leaveWaitAction`]:         { level: "branch", args: (f) => [f.a.id, f.a.waitId], foreign: [bId((b) => b.waitId)] },

  // ----- 门店设置 -----
  "app/[locale]/(staff)/_setup/actions#dismissSetupAction":  { level: "branchManager", args: (f) => [f.a.id] },
  "app/[locale]/(staff)/_setup/actions#markQrPrintedAction": { level: "branchManager", args: (f) => [f.a.id] },
  [`${BRANCH}/settings/booking-rules/actions#saveBookingRulesAction`]: { level: "branchManager", args: (f) => [f.a.id, rules] },
  [`${BRANCH}/settings/hours/actions#saveHoursAction`]:                { level: "branchManager", args: (f) => [f.a.id, [{ weekday: 1, opensAt: "10:00", closesAt: "22:00" }], 0] },
  [`${BRANCH}/settings/special-dates/actions#saveSpecialDatesAction`]: { level: "branchManager", args: (f) => [f.a.id, [], 0] },
  [`${BRANCH}/settings/tax/actions#saveTaxRulesAction`]:               { level: "branchManager", args: (f) => [f.a.id, {}] },
  [`${BRANCH}/settings/tables/actions#createAreaAction`]:      { level: "branchManager", args: (f) => [f.a.id, { en: "Matrix" }] },
  [`${BRANCH}/settings/tables/actions#renameAreaAction`]:      { level: "branchManager", args: (f) => [f.a.id, f.a.areaId, { en: "Renamed" }], foreign: [bId((b) => b.areaId, [{ en: "Renamed" }])] },
  [`${BRANCH}/settings/tables/actions#deleteAreaAction`]:      { level: "branchManager", args: (f) => [f.a.id, f.a.emptyAreaId], foreign: [bId((b) => b.emptyAreaId)] },
  [`${BRANCH}/settings/tables/actions#createTableAction`]:     { level: "branchManager", args: (f) => [f.a.id, tableInput(f.a.areaId, "N1")], foreign: [(f) => [f.a.id, tableInput(f.b.areaId, "N2")]] },
  [`${BRANCH}/settings/tables/actions#updateTableAction`]:     { level: "branchManager", args: (f) => [f.a.id, f.a.spare, tableInput(f.a.areaId, "N3")], foreign: [(f) => [f.a.id, f.b.spare, tableInput(f.a.areaId, "N4")], (f) => [f.a.id, f.a.spare, tableInput(f.b.areaId, "N5")]] },
  [`${BRANCH}/settings/tables/actions#moveTableAction`]:       { level: "branchManager", args: (f) => [f.a.id, f.a.spare, 10, 6], foreign: [bId((b) => b.spare, [10, 6])] },
  [`${BRANCH}/settings/tables/actions#placeTableAction`]:      { level: "branchManager", args: (f) => [f.a.id, f.a.spare], foreign: [bId((b) => b.spare)] },
  [`${BRANCH}/settings/tables/actions#setTableActiveAction`]:  { level: "branchManager", args: (f) => [f.a.id, f.a.spare, false], foreign: [bId((b) => b.spare, [false])] },
  [`${BRANCH}/settings/tables/actions#regenerateQrAction`]:    { level: "branchManager", args: (f) => [f.a.id, f.a.spare], foreign: [bId((b) => b.spare)] },

  // ----- 总部 -----
  [`${HQ}/branches/actions#createBranchAction`]:    { level: "hq", args: (f) => [{}, form({ slug: `mx-new-${f.suffix}`, "name.en": "Matrix new" })] },
  [`${HQ}/branches/actions#updateBranchAction`]:    { level: "hq", args: (f) => [f.a.id, {}, form({ "name.en": "Matrix renamed" })] },
  [`${HQ}/branches/actions#setBranchActiveAction`]: { level: "hq", args: (f) => [f.a.id, false, 0] },
  [`${HQ}/menu/actions#createCategoryAction`]:      { level: "hq", args: (f) => [{ en: "Matrix extra", zh: `mx-${f.suffix}` }] },
  [`${HQ}/menu/actions#renameCategoryAction`]:      { level: "hq", args: (f) => [f.categoryId, { en: "Matrix renamed" }] },
  [`${HQ}/menu/actions#deleteCategoryAction`]:      { level: "hq", args: (f) => [f.emptyCategoryId] },
  [`${HQ}/menu/actions#reorderCategoriesAction`]:   { level: "hq", args: (f) => [[f.categoryId]] },
  [`${HQ}/menu/actions#reorderItemsAction`]:        { level: "hq", args: (f) => [f.categoryId, [f.itemId]] },
  [`${HQ}/menu/actions#setItemActiveAction`]:       { level: "hq", args: (f) => [f.itemId, true] },
  [`${HQ}/menu/actions#saveItemAction`]:            { level: "hq", args: (f) => [f.itemId, { categoryId: f.categoryId, name: { en: "Matrix tea" }, priceCents: 200, version: "0".repeat(32) }] },
  "modules/privacy/actions#anonymiseMemberAction":  { level: "hq", args: (f) => [f.memberId] },

  // ----- 员工账号（foreign：本店经理对外店账号下手）-----
  "modules/auth/staff-actions#createStaffAction":        { level: "staffAdmin", args: (f) => [newStaff(f, f.a.id, "n1")], foreign: [(f) => [newStaff(f, f.b.id, "n2")]] },
  "modules/auth/staff-actions#updateStaffAction":        { level: "staffAdmin", args: (f) => [f.victimId, { name: "V", role: "branch_staff", branchId: f.a.id, locale: "en", opened: { name: "V", role: "branch_staff", branchId: f.a.id, locale: "en" } }], foreign: [(f) => [f.otherStaffId, { name: "Taken", role: "branch_staff", branchId: f.a.id, locale: "en" }]] },
  "modules/auth/staff-actions#setStaffActiveAction":     { level: "staffAdmin", args: (f) => [f.victimId, true], foreign: [(f) => [f.otherStaffId, false]] },
  "modules/auth/staff-actions#resetStaffPasswordAction": { level: "staffAdmin", args: (f) => [f.victimId, "matrix-new-password"], foreign: [(f) => [f.otherStaffId, "matrix-new-password"]] },
};

const fix = (f: Fixtures) => ({ from: "cash", to: "card", requestKey: `mx-fix-${f.suffix}` });
const cancel = (f: Fixtures, side: Side) => ({ lineId: side.orderLineId, quantity: 1, expectedRemaining: 1, reason: "changed_mind", note: "n", requestKey: `mx-cancel-${f.suffix}` });
const staffOrder = (f: Fixtures) => ({ items: [{ itemId: f.itemId, options: {}, quantity: 1, note: "n" }], idempotencyKey: `mx-staff-${f.a.id}` });

const newStaff = (f: Fixtures, branchId: number, tag: string) => ({ email: `mx-${tag}-${f.suffix}@matrix.test`, name: "New", password: "matrix-password", role: "branch_staff", branchId, locale: "en" });

// ---------- 替身：cookie、缓存刷新、界面文案 ----------

const session = vi.hoisted(() => {
  process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS = "true"; // next.config 的 authInterrupts：没有它 forbidden() 在 Next 之外会另抛错
  return { token: undefined as string | undefined };
});
// 限流在各自模块测；这里不许它把恶意输入挡在校验前面（那样就测不到里面了）。
vi.mock("@/lib/rate-limit", () => ({ createRateLimiter: () => () => ({ ok: true }) }));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (name === "pt_session" && session.token ? { name, value: session.token } : undefined),
    set: () => {},
    delete: () => {},
  }),
  headers: async () => new Headers(),
}));
vi.mock("next/cache", async (original) => ({ ...(await original<object>()), refresh: () => {}, revalidatePath: () => {}, revalidateTag: () => {} }));
vi.mock("next/server", async (original) => ({ ...(await original<object>()), connection: async () => {} }));
vi.mock("next-intl", async (original) => {
  const t = Object.assign((key: string) => key, { rich: (key: string) => key, raw: (key: string) => key, has: () => true });
  return { ...(await original<object>()), useTranslations: () => t, useLocale: () => "en", useFormatter: () => ({ number: String, dateTime: String }) };
});
vi.mock("next-intl/server", async (original) => {
  const t = Object.assign((key: string) => key, { rich: (key: string) => key, raw: (key: string) => key, has: () => true });
  return {
    ...(await original<object>()),
    getTranslations: async () => t,
    getLocale: async () => "en",
    getFormatter: async () => ({ number: String, dateTime: String, list: String, relativeTime: String }),
    getMessages: async () => ({}),
    getNow: async () => new Date(),
    getTimeZone: async () => "Asia/Singapore",
    setRequestLocale: () => {},
  };
});

// ---------- 从文件系统里找入口 ----------

const SRC = join(process.cwd(), "src");
const files = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .map((f) => join(SRC, f))
  .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
const rel = (file: string) => relative(SRC, file).replace(/\\/g, "/");
const urlOf = (file: string) => "/" + rel(file).replace(/^app\/(\[locale\]\/)?/, "").replace(/(^|\/)(page|route)\.tsx?$/, "");
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];

const load = (file: string) => import(/* @vite-ignore */ file) as Promise<Record<string, unknown>>;

async function discover() {
  const found = new Map<string, (...args: unknown[]) => unknown>();
  for (const file of files) {
    const name = rel(file);
    if (name.startsWith("app/") && /\/page\.tsx$/.test(name)) found.set(`page ${urlOf(file).replace(/^\/\(staff\)/, "")}`, async (...args) => (await load(file)).default && ((await load(file)).default as (p: unknown) => unknown)(args[0]));
    else if (name.startsWith("app/") && /\/route\.ts$/.test(name)) {
      const mod = await load(file);
      for (const method of METHODS) if (typeof mod[method] === "function") found.set(`${method} ${urlOf(file)}`, mod[method] as (...args: unknown[]) => unknown);
    } else if (/^\s*["']use server["']/m.test(readFileSync(file, "utf8"))) {
      const mod = await load(file);
      for (const [fn, value] of Object.entries(mod)) if (typeof value === "function") found.set(`${name.replace(/\.tsx?$/, "")}#${fn}`, value as (...args: unknown[]) => unknown);
    }
  }
  return found;
}

// ---------- 调用并归类结果 ----------

/** Next 用抛错表达跳登录和 403；别的异常原样抛出。 */
function thrownOutcome(e: unknown): Outcome {
  const digest = String((e as { digest?: unknown } | null)?.digest ?? "");
  if (digest.startsWith("NEXT_REDIRECT") && digest.includes("/login")) return "login";
  if (digest === "NEXT_HTTP_ERROR_FALLBACK;403") return "403";
  if (digest.startsWith("NEXT_REDIRECT") || digest === "NEXT_HTTP_ERROR_FALLBACK;404") return "ok";
  throw e;
}

/** 执行服务端组件树（不渲染客户端组件）：页面的检查写在 Suspense 里面的异步组件上。 */
async function resolveTree(node: unknown): Promise<void> {
  if (Array.isArray(node)) {
    for (const child of node) await resolveTree(child);
    return;
  }
  if (!isValidElement(node)) return;
  const { type, props } = node as { type: unknown; props: { children?: unknown } };
  if (typeof type === "function" && type.constructor.name === "AsyncFunction") return resolveTree(await (type as (p: unknown) => unknown)(props));
  await resolveTree(props.children);
}

type Result = { outcome: Outcome; value: unknown };

async function call(key: string, args: unknown[]): Promise<Result> {
  const fn = entries.get(key)!;
  try {
    if (key.startsWith("page ")) {
      await resolveTree(await fn(...args));
      return { outcome: "ok", value: null };
    }
    const value = await fn(...args);
    if (value instanceof Response) {
      const text = await value.text();
      const json = value.headers.get("content-type")?.startsWith("application/json");
      return { outcome: value.status === 401 ? "login" : value.status === 403 ? "403" : "ok", value: json ? JSON.parse(text) : text };
    }
    const error = (value as { ok?: boolean; error?: string } | null)?.error;
    return { outcome: error === "forbidden" ? "refused" : "ok", value };
  } catch (e) {
    return { outcome: thrownOutcome(e), value: null };
  }
}

// ---------- 记下写语句 ----------

let writes: string[] = [];
const rawQuery = Client.prototype.query;
Client.prototype.query = function (this: Client, ...args: unknown[]) {
  const first = args[0] as string | { text?: string };
  const text = (typeof first === "string" ? first : (first?.text ?? "")).trim();
  if (/^(insert|update|delete|truncate)\b/i.test(text)) writes.push(text.slice(0, 80));
  return (rawQuery as (...a: unknown[]) => unknown).apply(this, args);
} as typeof rawQuery;

// ---------- 数据 ----------

type Side = {
  id: number;
  slug: string;
  areaId: number;
  emptyAreaId: number;
  /** 有客人在吃的桌。 */
  tableId: number;
  /** 空桌。 */
  spare: number;
  token: string;
  sessionId: number;
  batchId: number;
  orderLineId: number;
  requestId: number;
  /** 购物车里还没下单的一行。 */
  cartLineId: number;
  guestKey: string;
  reservationId: number;
  code: string;
  waitId: number;
  /** 另一拨已经走了的客人的已付账单（更正付款方式用）。 */
  billId: number;
};
type Fixtures = { suffix: string; date: string; a: Side; b: Side; categoryId: number; emptyCategoryId: number; itemId: number; memberId: number; victimId: number; otherStaffId: number };

const suffix = Math.random().toString(36).slice(2, 8);
let fx: Fixtures;
let entries: Awaited<ReturnType<typeof discover>>;
const tokens = {} as Record<Caller, string | undefined>;
const staffIds: number[] = [];

const one = async <T>(query: SQL) => (await db.execute(query)).rows[0] as T;

async function seedSide(tag: "a" | "b" | "c", itemId: number, date: string): Promise<Side> {
  const branch = await createBranch({ slug: `mx-${tag}-${suffix}`, name: { en: `Matrix ${tag}` } });
  await seedDefaultTaxRules(branch.id);
  await replaceWeeklyHours(branch.id, [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, opensAt: "00:00", closesAt: "23:30" })));
  const area = await createArea(branch.id, { name: { en: `SECRET-${tag}` } });
  const emptyArea = await createArea(branch.id, { name: { en: `Empty-${tag}` } });
  const table = await createTable(branch.id, { areaId: area.id, code: `${tag}-T1`, capacityMax: 4 });
  const booked = await createTable(branch.id, { areaId: area.id, code: `${tag}-T2`, capacityMax: 4 });
  const spare = await createTable(branch.id, { areaId: area.id, code: `${tag}-T3`, capacityMax: 4 });

  const open = await openTable(branch.id, { tableId: table.id, partySize: 2, durationMinutes: 120 });
  const cart = await addCartLine(open.id, { itemId, quantity: 1, clientKey: `mx-line-${tag}-${suffix}` });
  const sent = await submitCart(open.id, { expectedVersion: cart.version, idempotencyKey: `mx-${tag}-${suffix}` });
  if (!sent.ok) throw new Error(sent.reason);
  const { batch } = await one<{ batch: number }>(sql`select id as batch from order_batches where session_id = ${open.id}`);
  const { line } = await one<{ line: number }>(sql`select id as line from order_lines where batch_id = ${batch}`);
  const { request } = await one<{ request: number }>(sql`insert into service_requests (brand_id, branch_id, session_id, kind) values (1, ${branch.id}, ${open.id}, 'water') returning id as request`);

  await addCartLine(open.id, { itemId, quantity: 1, clientKey: `mx-cart-${tag}-${suffix}` });
  const { cartLine } = await one<{ cartLine: number }>(sql`select id as "cartLine" from cart_lines where session_id = ${open.id}`);
  const { guestKey } = await one<{ guestKey: string }>(sql`select guest_key as "guestKey" from table_sessions where id = ${open.id}`);

  const r = await createReservation(
    { branchId: branch.id, startAt: `${date}T19:00:00+08:00`, partySize: 2, guestName: `SECRET-${tag}`, phone: `+65${{ a: 81, b: 82, c: 83 }[tag]}${String(Date.now()).slice(-6)}`, locale: "en", idempotencyKey: `mx-${tag}-${suffix}`, tableId: booked.id },
    { staff: true },
  );
  if (!r.ok) throw new Error(r.reason);
  await addToWaitlist(branch.id, { name: `SECRET-${tag}`, partySize: 2, phone: "", note: "", key: `mx-${tag}-${suffix}` });
  const { wait } = await one<{ wait: number }>(sql`select id as wait from waitlist_entries where branch_id = ${branch.id}`);
  const { token } = await one<{ token: string }>(sql`select qr_token as token from dining_tables where id = ${table.id}`);
  const { billId } = await one<{ billId: number }>(sql`
    with s as (insert into table_sessions (brand_id, branch_id, table_id, status, closed_at, cleared_at) values (1, ${branch.id}, ${spare.id}, 'cleared', now(), now()) returning id)
    insert into bills (brand_id, branch_id, session_id, order_type, table_code, status, lines, subtotal_cents, charges, total_cents, payment_method, paid_at)
    select 1, ${branch.id}, s.id, 'dine_in', ${`${tag}-T3`}, 'paid', '[]', 100, '[]', 100, 'cash', now() from s returning id as "billId"`);

  return { id: branch.id, slug: branch.slug, areaId: area.id, emptyAreaId: emptyArea.id, tableId: table.id, spare: spare.id, token, sessionId: open.id, batchId: batch, orderLineId: line, requestId: request, cartLineId: cartLine, guestKey, reservationId: r.reservation.id, code: r.reservation.publicCode, waitId: wait, billId };
}

async function account(tag: string, role: "hq_admin" | "branch_manager" | "branch_staff", branchId: number | null) {
  const email = `mx-${tag}-${suffix}@matrix.test`;
  const staff = await createStaff({ email, name: tag, password: "matrix-password", role, branchId });
  staffIds.push(staff.id);
  const result = await login(email, "matrix-password", "127.0.0.9");
  if (!result.ok) throw new Error(result.reason);
  return { id: staff.id, token: result.token };
}

beforeAll(async () => {
  entries = await discover();
  const date = zonedParts(new Date(Date.now() + 2 * 86_400_000), "Asia/Singapore").date;
  const categoryId = (await createCategory({ name: { en: `Matrix ${suffix}` } })).id;
  const emptyCategoryId = (await createCategory({ name: { en: `Matrix empty ${suffix}` } })).id;
  const itemId = (await createItem({ categoryId, name: { en: "Matrix tea" }, priceCents: 200 })).id;
  const a = await seedSide("a", itemId, date);
  const b = await seedSide("b", itemId, date);

  const made = {
    staff: await account("staff", "branch_staff", a.id),
    manager: await account("manager", "branch_manager", a.id),
    hq: await account("hq", "hq_admin", null),
    otherStaff: await account("otherstaff", "branch_staff", b.id),
    otherManager: await account("othermanager", "branch_manager", b.id),
    // 停用账号：用权限最大的角色，而且会话记录故意留着——只要有一处没看 is_active 就会露馅。
    disabled: await account("disabled", "hq_admin", null),
  };
  await db.execute(sql`update staff_users set is_active = false where id = ${made.disabled.id}`);
  for (const caller of CALLERS) tokens[caller] = caller === "anon" ? undefined : made[caller].token;
  const victim = await account("victim", "branch_staff", a.id);

  const { member } = await one<{ member: number }>(sql`select id as member from members where phone = (select phone from reservations where id = ${a.reservationId})`);
  fx = { suffix, date, a, b, categoryId, emptyCategoryId, itemId, memberId: member, victimId: victim.id, otherStaffId: made.otherStaff.id };
}, 60_000);

afterAll(async () => {
  Client.prototype.query = rawQuery;
  if (fx) await cleanup();
  await pool.end();
});

const idList = (ids: number[]) => sql.join(ids.map((id) => sql`${id}`), sql`, `);
// 合法参数里都带着 "Matrix" 或本次的后缀，恶意输入只换其中一个字段，所以建出来的东西总能认出来。
const branchesOfRun = async () => (await db.execute(sql`select id from branches where slug like ${`mx-%-${suffix}`} or name->>'en' = 'Matrix new'`)).rows.map((r) => r.id as number);

async function cleanup() {
  const b = idList(await branchesOfRun());
  const sessions = sql`(select id from table_sessions where branch_id in (${b}))`;
  const categories = sql`select id from menu_categories where id in (${idList([fx.categoryId, fx.emptyCategoryId])}) or name->>'en' = 'Matrix extra' or name->>'zh' = ${`mx-${suffix}`}`;
  for (const statement of [
    sql`delete from notification_outbox where dedupe_key in (select 'reservation:' || id || ':confirmation' from reservations where branch_id in (${b}))`,
    sql`delete from login_failures where ip in ('unknown', '127.0.0.9')`,
    sql`delete from members where phone in (select phone from reservations where branch_id in (${b}))`,
    sql`delete from waitlist_entries where branch_id in (${b})`,
    sql`delete from reservations where branch_id in (${b})`,
    sql`delete from bills where branch_id in (${b})`,
    sql`delete from service_requests where branch_id in (${b})`,
    sql`delete from order_batches where session_id in ${sessions}`,
    sql`delete from table_sessions where branch_id in (${b})`,
    sql`delete from table_blocks where table_id in (select id from dining_tables where branch_id in (${b}))`,
    sql`delete from dining_tables where branch_id in (${b})`,
    sql`delete from audit_log where actor_staff_id in (select id from staff_users where email like ${`mx-%-${suffix}@matrix.test`})`,
    sql`delete from staff_users where email like ${`mx-%-${suffix}@matrix.test`}`,
    sql`delete from branches where id in (${b})`,
    sql`delete from menu_items where category_id in (${categories})`,
    sql`delete from menu_categories where id in (${categories})`,
  ])
    await db.execute(statement);
}

/** 两家店和这次建的账号、菜品，当前的全部内容。 */
async function snapshot() {
  const b = idList([fx.a.id, fx.b.id]);
  const sessions = sql`(select id from table_sessions where branch_id in (${b}))`;
  const byBranch = ["bills", "branch_hours", "branch_menu_items", "branch_setup", "branch_special_dates", "dining_areas", "dining_tables", "order_batches", "reservation_rules", "reservations", "service_requests", "table_sessions", "tax_rules", "unpaid_closures", "waitlist_entries"];
  const queries = [
    ...byBranch.map((t) => sql`select * from ${sql.identifier(t)} where branch_id in (${b})`),
    sql`select * from branches where id in (${b})`,
    sql`select * from staff_users where id in (${idList(staffIds)}) or branch_id in (${b})`,
    sql`select * from cart_lines where session_id in ${sessions}`,
    sql`select * from bill_method_changes where bill_id in (select id from bills where branch_id in (${b}))`,
    sql`select * from order_lines where batch_id in (select id from order_batches where branch_id in (${b}))`,
    sql`select * from table_blocks where table_id in (select id from dining_tables where branch_id in (${b}))`,
    sql`select * from menu_items where id = ${fx.itemId}`,
  ];
  const out: string[] = [];
  for (const query of queries) out.push(JSON.stringify((await db.execute(query)).rows.map((r) => JSON.stringify(r)).sort()));
  return out;
}

const pageArgs = () => [
  {
    params: Promise.resolve({ locale: "en", branchId: String(fx.a.id), memberId: String(fx.memberId), itemId: String(fx.itemId) }),
    searchParams: Promise.resolve({}),
  },
];
const argsOf = (key: string, make: Call | undefined) => (key.startsWith("page ") ? pageArgs() : (make?.(fx) ?? []));
const staffPage = (key: string) => key.startsWith("page ") && ENTRIES[key]!.level !== "public";
const guarded = () => Object.entries(ENTRIES).filter(([, e]) => e.level !== "public");

describe("permission matrix", () => {
  test("every page, route handler and server action is listed, and nothing extra", () => {
    expect([...entries.keys()].sort()).toEqual(Object.keys(ENTRIES).sort());
  });

  test("actions and handlers must be declared in a file that starts with \"use server\"", () => {
    // 函数体里内联的 "use server" 不是模块导出，上面的扫描看不见：不许写。
    const inline = files.filter((f) => /^[ \t]+["']use server["']/m.test(readFileSync(f, "utf8"))).map(rel);
    expect(inline).toEqual([]);
  });

  // 先跑完所有「应该被拒」的调用，再跑放行的（放行的会改数据）。
  test("refused callers are refused and write nothing", async () => {
    const wrong: string[] = [];
    for (const [key, entry] of guarded()) {
      for (const caller of CALLERS) {
        const want = expected(entry.level, caller);
        if (want === "ok") continue;
        session.token = tokens[caller];
        writes = [];
        const got = (await call(key, argsOf(key, entry.args))).outcome;
        if (got !== want) wrong.push(`${key} as ${caller}: ${got}, expected ${want}`);
        else if (writes.length > 0) wrong.push(`${key} as ${caller}: refused but wrote ${writes[0]}`);
      }
    }
    expect(wrong).toEqual([]);
  }, 60_000);

  test("objects of another branch are refused and that branch does not change", async () => {
    const wrong: string[] = [];
    const before = await snapshot();
    for (const [key, entry] of Object.entries(ENTRIES)) {
      for (const [n, make] of (entry.foreign ?? []).entries()) {
        // 这一级里权限最小、又进得了本店的人：员工操作用员工，设置和账号用经理。
        session.token = tokens[entry.level === "branch" ? "staff" : "manager"];
        const { value } = await call(key, make(fx));
        const text = JSON.stringify(value) ?? "";
        const where = `${key} foreign #${n}`;
        if ((value as { ok?: boolean } | null)?.ok === true) wrong.push(`${where}: succeeded`);
        if (text.includes("SECRET-b") || text.includes("b-T")) wrong.push(`${where}: leaked ${text.slice(0, 120)}`);
        const after = await snapshot();
        if (JSON.stringify(after) !== JSON.stringify(before)) {
          wrong.push(`${where}: changed data in ${after.map((t, i) => (t === before[i] ? "" : i)).filter((i) => i !== "").join(",")}`);
          before.splice(0, before.length, ...after);
        }
      }
    }
    expect(wrong).toEqual([]);
  }, 60_000);

  test("every listed caller that should get in does", async () => {
    const wrong: string[] = [];
    for (const [key, entry] of Object.entries(ENTRIES)) {
      if (entry.level === "public" && key.startsWith("page ")) continue;
      for (const caller of CALLERS) {
        if (expected(entry.level, caller) !== "ok" || (entry.level === "public" && caller !== "anon")) continue;
        session.token = tokens[caller];
        for (const make of [entry.args, ...(entry.more ?? [])]) {
          const got = (await call(key, argsOf(key, make))).outcome;
          if (got !== (entry.allowed ?? "ok")) wrong.push(`${key} as ${caller}: ${got}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  }, 120_000);

  test("proxy answers staff page URLs the same way", async () => {
    const { default: proxy } = await import("@/proxy");
    const wrong: string[] = [];
    for (const key of Object.keys(ENTRIES).filter(staffPage)) {
      const path = key.slice("page ".length).replace("[branchId]", String(fx.a.id)).replace("[memberId]", String(fx.memberId)).replace("[itemId]", String(fx.itemId));
      for (const caller of CALLERS) {
        const want = expected(ENTRIES[key]!.level, caller);
        const headers: Record<string, string> = tokens[caller] ? { cookie: `${SESSION_COOKIE}=${tokens[caller]}` } : {};
        const response = await proxy(new NextRequest(`http://test${path}`, { headers }));
        const got: Outcome = response.headers.get("location")?.includes("/login") ? "login" : response.headers.get("x-middleware-rewrite")?.endsWith("/forbidden") ? "403" : "ok";
        if (got !== want) wrong.push(`${path} as ${caller}: ${got}, expected ${want}`);
      }
    }
    expect(wrong).toEqual([]);
  }, 60_000);

  // 307 / 改写会把 action 送到没有它的页面（浏览器得到 409）。要让它到达 action，由 action 自己跳登录或 403。
  test("proxy lets server action POSTs reach the action, so it can answer for itself", async () => {
    const { default: proxy } = await import("@/proxy");
    for (const caller of ["anon", "disabled", "otherStaff"] as const) {
      const headers: Record<string, string> = { "next-action": "abc", ...(tokens[caller] ? { cookie: `${SESSION_COOKIE}=${tokens[caller]}` } : {}) };
      const response = await proxy(new NextRequest(`http://test/branch/${fx.a.id}/menu`, { method: "POST", headers }));
      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("x-middleware-rewrite")).toMatch(new RegExp(`/branch/${fx.a.id}/menu$`));
    }
    // 带这个头的页面请求照样拦。
    const page = await proxy(new NextRequest(`http://test/branch/${fx.a.id}/menu`, { headers: { "next-action": "abc" } }));
    expect(page.headers.get("location")).toContain("/login");
  });
});

// ---------- 恶意输入：任何入口都不许因为一个乱写的值变成 500 ----------

const LONG = "x".repeat(20_000);
/** server action 的参数走 React Flight，浏览器能传任何这些东西。 */
const HOSTILE: unknown[] = [undefined, null, true, -1, 0, 1.5, 2_147_483_647, 2_147_483_648, 9_007_199_254_740_993, NaN, "", "abc", "2026-13-45", "2026-13-45T99:00:00+08:00", "0000-01-01", "a\0b", "\uD800", LONG, [], ["a", "b"], {}, { en: "a\0b" }, [null]];
const HOSTILE_TEXT = HOSTILE.filter((v): v is string => typeof v === "string").concat("-1", "1.5", "2147483648", "99999999999999999999", "9999-12-31");

/** 参数树里每个位置逐一换成一个坏值（其余保持合法）。 */
function* mutations(value: unknown, path = "args"): Generator<[string, unknown]> {
  if (value instanceof FormData) {
    for (const key of new Set(value.keys())) {
      for (const bad of HOSTILE_TEXT) {
        const copy = new FormData();
        for (const [k, v] of value.entries()) copy.append(k, k === key ? bad : v);
        yield [`${path}.${key}=${label(bad)}`, copy];
      }
    }
    return;
  }
  const entries = Array.isArray(value) ? [...value.entries()] : value !== null && typeof value === "object" ? Object.entries(value) : [];
  for (const [key, child] of entries) {
    const put = (next: unknown) => (Array.isArray(value) ? value.map((v, i) => (i === key ? next : v)) : { ...(value as object), [key]: next });
    for (const bad of HOSTILE) yield [`${path}.${key}=${label(bad)}`, put(bad)];
    for (const [where, next] of mutations(child, `${path}.${key}`)) yield [where, put(next)];
  }
}

const label = (v: unknown) => (v === LONG ? "long" : typeof v === "number" || v === undefined ? String(v) : JSON.stringify(v));

/** 路由和页面的入参：地址里的每一段、每个查询参数。 */
async function* urlMutations(key: string, args: unknown[]): AsyncGenerator<[string, unknown[]]> {
  const [first, second] = args as [Request | { params: Promise<object>; searchParams?: Promise<object> }, { params: Promise<object> } | undefined];
  if (first instanceof Request) {
    const url = new URL(first.url);
    const params = second ? await second.params : {};
    const body = first.method === "GET" ? undefined : await first.text();
    const request = (target: URL) => new Request(target, { method: first.method, headers: first.headers, body });
    for (const name of new Set(url.searchParams.keys())) {
      for (const bad of HOSTILE_TEXT) {
        const copy = new URL(url);
        copy.searchParams.set(name, bad);
        yield [`?${name}=${label(bad)}`, [request(copy), at(params as Record<string, string>)]];
      }
      const twice = new URL(url);
      twice.searchParams.append(name, "abc");
      yield [`?${name} repeated`, [request(twice), at(params as Record<string, string>)]];
    }
    for (const name of Object.keys(params)) for (const bad of HOSTILE_TEXT) yield [`[${name}]=${label(bad)}`, [request(url), at({ ...(params as Record<string, string>), [name]: bad })]];
    // 写接口的请求体：和 server action 的参数一样逐项换坏值，整个请求体也换。
    if (body && first.headers.get("content-type") === "application/json") {
      const parsed = JSON.parse(body) as unknown;
      for (const [where, next] of [...HOSTILE.map((bad) => [`body=${label(bad)}`, bad] as const), ...mutations(parsed, "body")])
        yield [where, [new Request(url, { method: first.method, headers: first.headers, body: JSON.stringify(next) }), at(params as Record<string, string>)]];
    }
    return;
  }
  if (first === undefined) return;
  const params = (await first.params) as Record<string, string>;
  const names = [...key.matchAll(/\[(\w+)\]/g)].map((m) => m[1]!);
  for (const name of names) for (const bad of HOSTILE_TEXT) yield [`[${name}]=${label(bad)}`, [{ ...first, params: Promise.resolve({ ...params, [name]: bad }) }]];
  for (const name of ["date", "range", "from", "to", "q", "page", "category", "branch"]) {
    for (const bad of [...HOSTILE_TEXT, ["a", "b"]]) {
      const search = { range: "custom", from: "2026-01-01", to: "2026-01-07", [name]: bad };
      yield [`?${name}=${label(bad)}`, [{ ...first, searchParams: Promise.resolve(search) }]];
    }
  }
}

describe("hostile input", () => {
  test("no page, route handler or action crashes (500) on a malformed value", async () => {
    const side = await seedSide("c", fx.itemId, fx.date);
    const own: Fixtures = { ...fx, a: side };
    const crashes = new Map<string, string>();
    const publicParams: Record<string, string> = { locale: "en", slug: side.slug, code: side.code, token: side.token };

    for (const [key, entry] of Object.entries(ENTRIES)) {
      // webhook 没配密钥时一律 503，自己的测试覆盖；登录的每种输入都要跑一次密码哈希，太慢，单独只测邮箱和跳转地址。
      if (key.includes("whatsapp")) continue;
      // 公开入口用匿名；存语种偏好只对登录员工做事，用员工身份测。
      session.token = key.endsWith("#saveMyLocaleAction") ? tokens.staff : entry.level === "public" ? undefined : tokens.hq;
      const isPage = key.startsWith("page ");
      const valid = isPage
        ? [[{ params: Promise.resolve({ ...publicParams, branchId: String(side.id), memberId: String(fx.memberId), itemId: String(fx.itemId) }), searchParams: Promise.resolve({}) }]]
        : [entry.args, ...(entry.more ?? [])].map((make) => make?.(own) ?? []);
      const variants = async function* () {
        for (const one of valid) yield* isPage || /^(GET|POST) /.test(key) ? urlMutations(key, one) : mutations(one);
      };
      for await (const [where, args] of variants()) {
        if (key.endsWith("#loginAction") && where.includes("password")) continue;
        let failure: string | null = null;
        try {
          const fn = entries.get(key)!;
          if (isPage) await resolveTree(await fn(...(args as unknown[])));
          else {
            const value = await fn(...(args as unknown[]));
            if (value instanceof Response && value.status >= 500) failure = `status ${value.status}`;
          }
        } catch (e) {
          try {
            thrownOutcome(e);
          } catch {
            failure = e instanceof Error ? `${e.name}: ${(e.cause instanceof Error ? e.cause : e).message.split("\n")[0]!.slice(0, 120)}` : String(e);
          }
        }
        if (failure) crashes.set(`${key} :: ${failure}`, where);
      }
    }
    expect([...crashes].map(([what, where]) => `${what}  <- ${where}`)).toEqual([]);
  }, 300_000);
});
