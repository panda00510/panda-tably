// 食客点单页和服务端共用的数据形状。只有类型和纯函数，客户端组件可以安全导入（不会把 db 打进前端包）。
import type { LocalizedText } from "@/i18n/localized-text";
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
};
export type GuestCategory = { id: number; name: LocalizedText; items: GuestDish[] };

/** 食客看到的购物车：没有会话 id 等内部字段。version 用于提交时的乐观锁。 */
export type GuestCart = { version: number; lines: CartLineView[]; subtotalCents: number };

export type GuestOrder = {
  seq: number;
  createdAt: number;
  status: "submitted" | "served";
  subtotalCents: number;
  lines: { name: LocalizedText; options: OrderedOption[]; quantity: number; lineTotalCents: number; note: string | null }[];
};

/** 每道菜现在是否售罄：[菜品 id, 1 = 售罄]。菜品集合变了（上下架）客户端就重新取一遍菜单。 */
export type GuestAvailability = [itemId: number, soldOut: 0 | 1][];

export type GuestState = { cart: GuestCart; orders: GuestOrder[]; availability: GuestAvailability };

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
  | { ok: false; reason: "stale" | "empty"; cart: GuestCart }
  | { ok: false; reason: "lines_unavailable"; lineIds: number[]; cart: GuestCart }
  | GuestFailure;

export type AddLineInput = { itemId: number; options: Record<string, string[]>; quantity: number; clientKey: string };
export type SubmitInput = { expectedVersion: number; idempotencyKey: string };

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
