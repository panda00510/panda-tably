// 食客点单页和服务端共用的数据形状。只有类型和纯函数，客户端组件可以安全导入（不会把 db 打进前端包）。
import type { LocalizedText } from "@/i18n/localized-text";
import type { FloorRequestKind } from "@/modules/branch-tables";
import type { Allergen, DietTag, SpiceLevel } from "@/modules/hq-menu";
import type { CartLineView } from "./cart";
import type { OrderedOption } from "./schema";

export type GuestOption = { id: string; name: LocalizedText; priceDeltaCents: number };
export type GuestOptionGroup = { id: string; name: LocalizedText; minSelect: number; maxSelect: number; options: GuestOption[] };
export type GuestDish = {
  id: number;
  name: LocalizedText;
  description: LocalizedText;
  imageUrl: string | null;
  priceCents: number;
  soldOut: boolean;
  optionGroups: GuestOptionGroup[];
  /** null = 菜单没写辣度。 */
  spiceLevel: SpiceLevel | null;
  tags: DietTag[];
  /** 空 = 菜单没写过敏原，绝不能当成「不含」。 */
  allergens: Allergen[];
};
export type GuestCategory = { id: number; name: LocalizedText; items: GuestDish[] };

/** 食客看到的购物车：没有会话 id 等内部字段。version 用于提交时的乐观锁。 */
export type GuestCart = { version: number; lines: CartLineView[]; subtotalCents: number };

export type GuestOrder = {
  seq: number;
  createdAt: number;
  /** cancelled：这一批全退了。 */
  status: "submitted" | "served" | "cancelled";
  subtotalCents: number;
  /** quantity / lineTotalCents 是退菜之后剩下的；cancelled 是退掉的份数（D34）；served：这道菜上了没有（D32）。 */
  lines: { name: LocalizedText; options: OrderedOption[]; quantity: number; cancelled: number; lineTotalCents: number; note: string | null; served: boolean }[];
};

/** 每道菜现在是否售罄、现价：[菜品 id, 1 = 售罄, 价格（分）]。 */
export type GuestAvailability = [itemId: number, soldOut: 0 | 1, priceCents: number][];

/** 给厨房的备注最多几个字（D31）。 */
export const NOTE_MAX = 100;

export const SERVICE_KINDS = ["water", "help", "bill"] as const satisfies readonly FloorRequestKind[];
export type ServiceKind = FloorRequestKind;
/** 叫服务员 / 撤回的先后（M13）：哪个页面（clientId）的第几次操作。重试沿用同一个，服务端只认更大的 seq。 */
export type ServiceMark = { clientId: string; seq: number };
/** waiting：服务员还没来；done：刚处理完（只保留 2 分钟，给客人一个回音）。没有请求的种类不出现。 */
export type GuestRequest = { kind: ServiceKind; status: "waiting" | "done" };

/**
 * 菜单里要重新取整页才换得掉的部分（有哪些菜、各自的选项）压成一个短串，轮询时和页面上的菜单比对。
 * 售罄和价格不算，轮询直接换。
 */
export function menuShape(categories: { items: Pick<GuestDish, "id" | "optionGroups">[] }[]): string {
  let hash = 0;
  for (const c of JSON.stringify(categories.flatMap((x) => x.items.map((d) => [d.id, d.optionGroups])))) hash = (Math.imul(hash, 31) + c.charCodeAt(0)) | 0;
  return hash.toString(36);
}

/** menu：menuShape 算出的串。 */
export type GuestState = { cart: GuestCart; orders: GuestOrder[]; availability: GuestAvailability; requests: GuestRequest[]; menu: string };

export type GuestRequestResult = { ok: true; requests: GuestRequest[] } | GuestFailure;

export type GuestFailure =
  | { ok: false; reason: "closed" } // 桌没开台 / 已关台 / 码失效
  | { ok: false; reason: "rate_limited"; retryAfterSeconds: number }
  | { ok: false; reason: "invalid" };

export type GuestAddResult =
  | { ok: true; cart: GuestCart }
  | { ok: false; reason: "unavailable"; why: "unavailable" | "soldOut" | "badOptions" }
  | { ok: false; reason: "cart_full" }
  | GuestFailure;

export type GuestSetQuantityResult = { ok: true; cart: GuestCart } | GuestFailure;

export type GuestSubmitResult =
  | { ok: true; seq: number; replayed: boolean; cart: GuestCart; orders: GuestOrder[] }
  | { ok: false; reason: "stale" | "empty" | "price_changed"; cart: GuestCart }
  | { ok: false; reason: "lines_unavailable"; lineIds: number[]; cart: GuestCart }
  | GuestFailure;

/** 含税费的金额（服务端按结账同一套规则算）：预估、到目前为止的账单、结束页的实收。界面只显示，不自己算税。 */
export type GuestQuote = { subtotalCents: number; charges: { name: string; rateBp: number; amountCents: number }[]; totalCents: number };

export type AddLineInput = { itemId: number; options: Record<string, string[]>; quantity: number; note?: string; clientKey: string };
/** seenPrices：食客看到的单价，和现价对不上就先提醒、不下单（D39）。 */
export type SubmitInput = { expectedVersion: number; idempotencyKey: string; seenPrices?: [lineId: number, unitPriceCents: number][] };

/** 选项选择的基本校验，和服务端 priceSelection 同一套规则（客户端用来禁用「加入」按钮和算实时价格）。 */
export function checkSelection(groups: GuestOptionGroup[], selected: Record<string, string[]>):
  | { ok: true; deltaCents: number }
  | { ok: false; groupId: string } {
  let deltaCents = 0;
  for (const g of groups) {
    const picks = selected[g.id] ?? [];
    if (picks.length < g.minSelect || picks.length > g.maxSelect) return { ok: false, groupId: g.id };
    for (const id of picks) deltaCents += g.options.find((o) => o.id === id)?.priceDeltaCents ?? 0;
  }
  return { ok: true, deltaCents };
}
