import type { LocalizedText } from "@/i18n/localized-text";
import { postJson } from "@/lib/post-json";
import type { CartLineView } from "../cart";
import type { OrderedOption } from "../schema";
import {
  checkSelection,
  type AddLineInput,
  type GuestAddResult,
  type GuestDish,
  type GuestOrder,
  type GuestRequest,
  type GuestRequestResult,
  type GuestSetQuantityResult,
  type GuestState,
  type GuestSubmitResult,
  type ServiceKind,
  type ServiceMark,
  type SubmitInput,
} from "../guest-types";

// 食客点单页的客户端状态机（和 React 无关，可单测）。
// 原则：
//  1. 乐观显示：点一下马上变（overlay / pending），服务端回来后用服务端的购物车覆盖。
//  2. 改动串行发送。+/- 发的是「增量」（同桌多人同时点 + 会累加，不互相覆盖），连点会合并成一次增量；
//     删除一行（setLineQuantity 0）发的是目标值。
//  3. 轮询结果在有改动在途、或轮询发出后又有改动完成时一律丢弃，所以不会把没发完的乐观改动刷掉。
//  4. 网络抖动或 8 秒没回应自动重试 2 次：加行带 clientKey、增量带 changeKey、提交带幂等键，重试都是安全的。

export type GuestActions = {
  add(token: string, input: AddLineInput): Promise<GuestAddResult>;
  setQuantity(token: string, lineId: number, quantity: number): Promise<GuestSetQuantityResult>;
  changeQuantity(token: string, lineId: number, delta: number, changeKey: string): Promise<GuestSetQuantityResult>;
  submit(token: string, input: SubmitInput): Promise<GuestSubmitResult>;
  service(token: string, kind: ServiceKind, on: boolean, mark: ServiceMark): Promise<GuestRequestResult>;
};
export type PollResult = { status: "ok"; state: GuestState } | { status: "closed" | "limited" | "error" };

/**
 * 写请求走可中断的接口（M12）：8 秒没回应真的中断，不会像 server action 那样让后面的请求排在卡住的那个后面。
 * sessionKey 是页面打开时那一拨客人的会话凭据：换了一拨客人后旧页面的操作一律 closed。
 */
export function guestApi(sessionKey: string): GuestActions {
  const post = <T>(token: string, op: string, body: object) => postJson<T>(`/api/t/${encodeURIComponent(token)}/${op}`, { sessionKey, ...body });
  return {
    add: (token, input) => post(token, "add", { input }),
    setQuantity: (token, lineId, quantity) => post(token, "set-quantity", { lineId, quantity }),
    changeQuantity: (token, lineId, delta, changeKey) => post(token, "change-quantity", { lineId, delta, changeKey }),
    submit: (token, input) => post(token, "submit", { input }),
    service: (token, kind, on, mark) => post(token, "service", { kind, on, ...mark }),
  };
}

export type DisplayLine = CartLineView & {
  /** 还没被服务端确认的行（选项菜加入中）：不能改数量。 */
  pending: boolean;
  /** 提交被拒时，服务端指出的有问题的行。 */
  flagged: boolean;
  /** 提交时发现价格变了：食客原来看到的单价。 */
  wasCents: number | null;
};

export type NoticeKind = "sold_out" | "unavailable" | "bad_options" | "cart_full" | "rate_limited" | "invalid" | "network";
export type Notice = { id: number; kind: NoticeKind; seconds?: number };

export type SubmitPhase =
  | { phase: "idle" | "sending" | "stale" | "empty" | "price_changed" }
  | { phase: "sent"; seq: number }
  | { phase: "lines_unavailable" }
  | { phase: "error"; kind: "network" | "rate_limited" | "invalid"; seconds?: number };

export type GuestView = {
  lines: DisplayLine[];
  /** 能下单的菜品件数（不含售罄 / 下架的行）。 */
  count: number;
  problemCount: number;
  subtotalCents: number;
  orders: GuestOrder[];
  /** 每个菜品在购物车里的件数（含乐观改动）。 */
  qtyByItem: Record<number, number>;
  /** 菜品 id → 是否售罄（来自最新一次同步）。 */
  soldOut: Record<number, boolean>;
  /** 菜品 id → 现价（分），同上。 */
  price: Record<number, number>;
  /** 最新一次同步的菜单形状（menuShape）：和页面上的菜单对不上就重新取整页。 */
  menu: string;
  /** 叫服务员的状态（含还没确认的乐观改动）。 */
  requests: GuestRequest[];
  closed: boolean;
  offline: boolean;
  busy: boolean;
  notice: Notice | null;
  submit: SubmitPhase;
};

type Pending = {
  tempId: number;
  clientKey: string;
  itemId: number;
  name: LocalizedText;
  selection: Record<string, string[]>;
  options: OrderedOption[];
  note: string | null;
  unitPriceCents: number;
  quantity: number;
  /** 免选项、没写备注的菜：卡片上的 +/- 会继续改它的数量。 */
  simple: boolean;
  sentQuantity: number | null;
};

type Deps = {
  token: string;
  initial: GuestState;
  actions: GuestActions;
  fetchState: () => Promise<PollResult>;
  newKey: () => string;
  sleep?: (ms: number) => Promise<void>;
};

const MAX_QTY = 20;
const RETRY_DELAYS = [400, 1200];
const clamp = (n: number) => Math.min(MAX_QTY, Math.max(0, n));
/** 没有选项也没有备注：卡片上的 +/- 可以直接改的行。 */
const isPlain = (l: { options: unknown[]; note: string | null }) => l.options.length === 0 && !l.note;

/** 选的是不是同样的选项（只看名字，加价可能刚改过）。 */
const sameOptions = (a: OrderedOption[], b: OrderedOption[]) => {
  const names = (list: OrderedOption[]) => JSON.stringify(list.map((o) => [Object.entries(o.group).sort(), Object.entries(o.option).sort()]));
  return names(a) === names(b);
};

export function describeSelection(dish: Pick<GuestDish, "optionGroups">, selection: Record<string, string[]>): OrderedOption[] {
  return dish.optionGroups.flatMap((g) =>
    (selection[g.id] ?? []).flatMap((id) => {
      const o = g.options.find((x) => x.id === id);
      return o ? [{ group: g.name, option: o.name, priceDeltaCents: o.priceDeltaCents }] : [];
    }),
  );
}

/** 网络失败或超时按 RETRY_DELAYS 再试（请求带幂等键，重试不会重复）；登录失效（401 / 403）再试也一样，直接抛。员工代点也用它。 */
export async function retrying<T>(fn: () => Promise<T>, sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      const status = (e as { status?: number }).status;
      if (i >= RETRY_DELAYS.length || status === 401 || status === 403) throw e;
      await sleep(RETRY_DELAYS[i]!);
    }
  }
}

// 叫服务员 / 撤回的序号（M13）：按桌码存在 sessionStorage，刷新页面接着往上数；用不了时只留在内存。
const marks = new Map<string, ServiceMark>();

function nextMark(token: string, newKey: () => string): ServiceMark {
  const storageKey = `service-mark:${token}`;
  let last: ServiceMark | null = marks.get(token) ?? null;
  try {
    last ??= JSON.parse(sessionStorage.getItem(storageKey) ?? "null") as ServiceMark | null;
  } catch {}
  const mark = { clientId: last?.clientId ?? newKey(), seq: (last?.seq ?? 0) + 1 };
  marks.set(token, mark);
  try {
    sessionStorage.setItem(storageKey, JSON.stringify(mark));
  } catch {}
  return mark;
}

export class GuestStore {
  private server: GuestState;
  private overlay = new Map<number, { qty: number; seq: number }>();
  /** 每行还没被服务端确认的增量：unsent 还没发，sent 在途。显示数量 = 服务端数量 + 两者。 */
  private deltas = new Map<number, { unsent: number; sent: number }>();
  private adds: Pending[] = [];
  /** 叫服务员的乐观状态：种类 → 要不要叫。 */
  private asking = new Map<ServiceKind, boolean>();
  private flagged = new Set<number>();
  /**
   * 每行第一次看到的单价（D39）。轮询会悄悄换成新价，所以这里不跟着变，只有提醒过食客之后才更新；
   * 提交时一起发出去，由服务端比对。
   */
  private seenPrice = new Map<number, number>();
  private was = new Map<number, number>();
  private inflight = 0;
  private epoch = 0;
  private seq = 0;
  private tempIds = 0;
  private noticeId = 0;
  private tail: Promise<unknown> = Promise.resolve();
  private polling = false;
  private failures = 0;
  private closed = false;
  private offline = false;
  private notice: Notice | null = null;
  private submitPhase: SubmitPhase = { phase: "idle" };
  private attempt: { version: number; key: string; input?: SubmitInput } | null = null;
  private snapshot: GuestView;
  private listeners = new Set<() => void>();

  constructor(private deps: Deps) {
    this.server = deps.initial;
    this.rememberPrices();
    this.snapshot = this.build();
  }

  subscribe = (cb: () => void) => {
    this.listeners.add(cb);
    return () => void this.listeners.delete(cb);
  };
  getSnapshot = () => this.snapshot;

  // ---------- 意图 ----------

  /** 从菜品弹层加一行（选项、数量、备注）。乐观地先显示成「加入中」的行。 */
  add(dish: GuestDish, selection: Record<string, string[]>, quantity: number, note = "") {
    const priced = checkSelection(dish.optionGroups, selection);
    if (!priced.ok || this.closed) return;
    this.resetSubmit();
    const text = note.replace(/\s+/g, " ").trim() || null;
    const p = this.pending(dish, selection, clamp(quantity), dish.optionGroups.length === 0 && !text, priced.deltaCents, text);
    this.adds.push(p);
    this.emit();
    this.enqueue(() => this.sendAdd(p));
  }

  /**
   * 卡片上的 +/-（免选项的菜）：改没有备注的最后一行，没有就新加一行。
   * 「−」在只剩带备注的行时改这道菜的最后一行：卡片上的数字是这道菜的总份数，按了就要少一份。
   */
  bumpSimple(dish: GuestDish, delta: 1 | -1) {
    if (this.closed) return;
    this.resetSubmit();
    const pending = this.adds.find((a) => a.simple && a.itemId === dish.id);
    if (pending) {
      pending.quantity = clamp(pending.quantity + delta);
      if (pending.quantity === 0 && pending.sentQuantity === null) this.adds.splice(this.adds.indexOf(pending), 1);
      this.emit();
      return;
    }
    // 发送中：现有的行正在下单，「+」算下一单的新行，「−」不动。
    const mine = this.sending ? [] : this.build().lines.filter((l) => l.itemId === dish.id && !l.pending && !l.problem);
    const primary = mine.findLast(isPlain) ?? (delta < 0 ? mine.at(-1) : undefined);
    if (primary) return this.changeLine(primary.id, delta);
    if (delta < 0) return;
    const p = this.pending(dish, {}, 1, true, 0, null);
    this.adds.push(p);
    this.emit();
    this.enqueue(() => this.sendAdd(p));
  }

  /** 叫服务员（on）或撤回。已经是这个状态就什么也不做，所以连点只发一次。 */
  service(kind: ServiceKind, on: boolean) {
    if (this.closed || this.snapshot.requests.some((r) => r.kind === kind && r.status === "waiting") === on) return;
    this.asking.set(kind, on);
    this.emit();
    const mark = nextMark(this.deps.token, this.deps.newKey);
    this.enqueue(async () => {
      let r: GuestRequestResult;
      try {
        r = await this.retrying(() => this.deps.actions.service(this.deps.token, kind, on, mark));
      } catch {
        this.asking.delete(kind);
        this.fail("network");
        void this.requestResync();
        return;
      }
      // 之后又点了相反的操作时，保留新的乐观值。
      if (this.asking.get(kind) === on) this.asking.delete(kind);
      if (r.ok) this.server = { ...this.server, requests: r.requests };
      else if (r.reason === "closed") this.closed = true;
      else if (r.reason === "rate_limited") this.fail("rate_limited", r.retryAfterSeconds);
      else this.fail("invalid");
    });
  }

  /** 购物车里给某一行 +1 / -1（减到 0 即删除）。发增量，同桌多人同时点会累加。 */
  changeLine(lineId: number, delta: 1 | -1) {
    const line = this.snapshot.lines.find((l) => l.id === lineId);
    if (!line || line.pending || this.closed || this.sending) return;
    if (clamp(line.quantity + delta) === line.quantity) return;
    this.resetSubmit();
    const entry = this.deltas.get(lineId) ?? { unsent: 0, sent: 0 };
    entry.unsent += delta;
    this.deltas.set(lineId, entry);
    this.emit();
    this.enqueue(() => this.sendDelta(lineId));
  }

  /** 购物车里把某一行设成指定数量（0 = 删除）。 */
  setLineQuantity(lineId: number, quantity: number) {
    const line = this.snapshot.lines.find((l) => l.id === lineId);
    if (!line || line.pending || this.closed || this.sending) return;
    const qty = clamp(quantity);
    if (qty === line.quantity) return;
    this.resetSubmit();
    const seq = ++this.seq;
    this.overlay.set(lineId, { qty, seq });
    this.emit();
    this.enqueue(() => this.sendQuantity(lineId));
  }

  async submit() {
    if (this.inflight > 0 || this.closed) return;
    const version = this.server.cart.version;
    // 同一份购物车（同一个版本）的重试用同一个幂等键；购物车变了才换新键。
    if (this.attempt?.version !== version) this.attempt = { version, key: this.deps.newKey() };
    const seenPrices = this.server.cart.lines.flatMap((l): [number, number][] => (this.seenPrice.has(l.id) ? [[l.id, this.seenPrice.get(l.id)!]] : []));
    const input = { expectedVersion: version, idempotencyKey: this.attempt.key, seenPrices };
    this.attempt.input = input;
    this.submitPhase = { phase: "sending" };
    this.flagged = new Set();
    this.was = new Map();
    this.emit();
    await this.enqueue(async () => {
      let r: GuestSubmitResult;
      try {
        r = await this.retrying(() => this.deps.actions.submit(this.deps.token, input));
      } catch {
        this.submitPhase = { phase: "error", kind: "network" };
        return;
      }
      if (r.ok) {
        this.server = { ...this.server, cart: r.cart, orders: r.orders };
        this.attempt = null;
        this.submitPhase = { phase: "sent", seq: r.seq };
      } else if (r.reason === "stale" || r.reason === "empty") {
        this.server = { ...this.server, cart: r.cart };
        this.submitPhase = { phase: r.reason };
      } else if (r.reason === "price_changed") {
        this.server = { ...this.server, cart: r.cart };
        for (const l of r.cart.lines) {
          const seen = this.seenPrice.get(l.id);
          if (l.unitPriceCents === null || seen === undefined || seen === l.unitPriceCents) continue;
          this.was.set(l.id, seen);
          this.seenPrice.set(l.id, l.unitPriceCents);
        }
        this.submitPhase = { phase: "price_changed" };
      } else if (r.reason === "lines_unavailable") {
        this.server = { ...this.server, cart: r.cart };
        this.flagged = new Set(r.lineIds);
        this.submitPhase = { phase: "lines_unavailable" };
      } else if (r.reason === "closed") {
        this.closed = true;
      } else {
        this.submitPhase = { phase: "error", kind: r.reason, seconds: r.reason === "rate_limited" ? r.retryAfterSeconds : undefined };
      }
    });
  }

  resetSubmit() {
    if (this.submitPhase.phase === "idle" || this.submitPhase.phase === "sending") return;
    this.submitPhase = { phase: "idle" };
    this.flagged = new Set();
    this.was = new Map();
    this.emit();
  }

  /** 轮询：只在没有改动在途时采纳结果。 */
  async poll() {
    if (this.closed || this.polling) return;
    this.polling = true;
    const startedAt = this.epoch;
    const r = await this.deps.fetchState().catch((): PollResult => ({ status: "error" }));
    this.polling = false;
    if (r.status === "closed") {
      this.closed = true;
    } else if (r.status === "error") {
      this.failures++;
      this.offline = this.failures >= 2;
    } else if (r.status === "ok") {
      this.failures = 0;
      this.offline = false;
      if (this.inflight === 0 && this.epoch === startedAt) {
        this.server = r.state;
        // 上一次发送没收到回信，购物车版本却已经变了：问一下那一单到底下没下。
        if (this.submitPhase.phase === "error" && this.submitPhase.kind === "network" && this.attempt?.input && r.state.cart.version !== this.attempt.version)
          void this.confirmSubmit(this.attempt.input);
      }
    }
    this.emit();
  }

  // ---------- 内部 ----------

  private get sending() {
    return this.submitPhase.phase === "sending";
  }

  /**
   * 拿原来的幂等键再问一次。版本已经不是那一次的版本，服务端绝不会因此多下一单：
   * 下过了返回原来那批（显示「已发送」），没下过返回别的结果（撤掉「没连上」，回到普通状态）。
   */
  private confirmSubmit(input: SubmitInput) {
    return this.enqueue(async () => {
      let r: GuestSubmitResult;
      try {
        r = await this.retrying(() => this.deps.actions.submit(this.deps.token, input));
      } catch {
        return; // 下一次轮询再问
      }
      const waiting = this.submitPhase.phase === "error"; // 期间关过弹层就不再弹结果
      if (r.ok) {
        this.server = { ...this.server, cart: r.cart, orders: r.orders };
        this.attempt = null;
        if (waiting) this.submitPhase = { phase: "sent", seq: r.seq };
        return;
      }
      if (r.reason === "closed") this.closed = true;
      else if ("cart" in r) this.server = { ...this.server, cart: r.cart };
      if (waiting) this.submitPhase = { phase: "idle" };
    });
  }

  private pending(dish: GuestDish, selection: Record<string, string[]>, quantity: number, simple: boolean, delta: number, note: string | null): Pending {
    return {
      tempId: -++this.tempIds,
      clientKey: this.deps.newKey(),
      itemId: dish.id,
      name: dish.name,
      selection,
      options: describeSelection(dish, selection),
      note,
      unitPriceCents: (this.server.availability.find(([id]) => id === dish.id)?.[2] ?? dish.priceCents) + delta,
      quantity,
      simple,
      sentQuantity: null,
    };
  }

  private rememberPrices() {
    for (const l of this.server.cart.lines) if (l.unitPriceCents !== null && !this.seenPrice.has(l.id)) this.seenPrice.set(l.id, l.unitPriceCents);
  }

  private emit() {
    this.rememberPrices();
    this.snapshot = this.build();
    for (const cb of this.listeners) cb();
  }

  /** 改动串行发送；在途期间 busy，轮询结果作废。 */
  private enqueue<T>(op: () => Promise<T>): Promise<T> {
    this.inflight++;
    this.epoch++;
    this.emit();
    const result = this.tail.then(op);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    ).then(() => {
      this.inflight--;
      this.epoch++;
      this.emit();
    });
    return result;
  }

  private retrying<T>(fn: () => Promise<T>): Promise<T> {
    return retrying(fn, this.deps.sleep);
  }

  private fail(kind: NoticeKind, seconds?: number) {
    this.notice = { id: ++this.noticeId, kind, seconds };
  }

  private async sendAdd(p: Pending) {
    // 还没发出去就被减到 0：不用发。
    if (p.quantity === 0) return void this.drop(p);
    p.sentQuantity = p.quantity;
    let r: GuestAddResult;
    try {
      r = await this.retrying(() => this.deps.actions.add(this.deps.token, { itemId: p.itemId, options: p.selection, quantity: p.sentQuantity!, note: p.note ?? undefined, clientKey: p.clientKey }));
    } catch {
      this.drop(p);
      this.fail("network");
      void this.requestResync();
      return;
    }
    if (r.ok) {
      this.server = { ...this.server, cart: r.cart };
      // 食客点「加入」时看到的是手机上的价，可能已经过时：以那个价为准，提交时才比得出来。
      const added = r.cart.lines.findLast((l) => l.itemId === p.itemId && l.note === p.note && !this.seenPrice.has(l.id) && sameOptions(l.options, p.options));
      if (added) this.seenPrice.set(added.id, p.unitPriceCents);
      // 等待期间卡片上又点了 +/-：新行已经在了，把差额当成对它的数量修改接着发。
      if (p.simple && p.quantity !== p.sentQuantity) {
        const line = r.cart.lines.findLast((l) => l.itemId === p.itemId && isPlain(l));
        if (line) {
          const entry = this.deltas.get(line.id) ?? { unsent: 0, sent: 0 };
          entry.unsent += p.quantity - p.sentQuantity!;
          this.deltas.set(line.id, entry);
          void this.enqueue(() => this.sendDelta(line.id));
        }
      }
      this.drop(p);
      return;
    }
    this.drop(p);
    if (r.reason === "closed") this.closed = true;
    else if (r.reason === "unavailable") {
      this.fail(r.why === "soldOut" ? "sold_out" : r.why === "badOptions" ? "bad_options" : "unavailable");
      void this.requestResync();
    } else if (r.reason === "cart_full") this.fail("cart_full");
    else if (r.reason === "rate_limited") this.fail("rate_limited", r.retryAfterSeconds);
    else this.fail("invalid");
  }

  private drop(p: Pending) {
    const i = this.adds.indexOf(p);
    if (i >= 0) this.adds.splice(i, 1);
  }

  private async sendQuantity(lineId: number) {
    const target = this.overlay.get(lineId);
    if (!target) return;
    const settle = () => {
      if (this.overlay.get(lineId)?.seq === target.seq) this.overlay.delete(lineId);
    };
    const current = this.server.cart.lines.find((l) => l.id === lineId);
    if (!current || current.quantity === target.qty) return settle(); // 行已被别人删掉 / 前一次已经改到了
    let r: GuestSetQuantityResult;
    try {
      r = await this.retrying(() => this.deps.actions.setQuantity(this.deps.token, lineId, target.qty));
    } catch {
      settle();
      this.fail("network");
      void this.requestResync();
      return;
    }
    settle();
    if (r.ok) this.server = { ...this.server, cart: r.cart };
    else if (r.reason === "closed") this.closed = true;
    else if (r.reason === "rate_limited") this.fail("rate_limited", r.retryAfterSeconds);
    else this.fail("invalid");
  }

  private async sendDelta(lineId: number) {
    const entry = this.deltas.get(lineId);
    if (!entry || entry.unsent === 0) return; // 连点已经合并进前一次发送
    const delta = entry.unsent;
    entry.unsent = 0;
    entry.sent += delta;
    const key = this.deps.newKey(); // 这一次增量的 key：重试复用，服务端只算一次
    const done = () => {
      entry.sent -= delta;
      if (entry.unsent === 0 && entry.sent === 0) this.deltas.delete(lineId);
    };
    let r: GuestSetQuantityResult;
    try {
      r = await this.retrying(() => this.deps.actions.changeQuantity(this.deps.token, lineId, delta, key));
    } catch {
      done();
      this.fail("network");
      void this.requestResync();
      return;
    }
    done();
    if (r.ok) this.server = { ...this.server, cart: r.cart };
    else if (r.reason === "closed") this.closed = true;
    else if (r.reason === "rate_limited") this.fail("rate_limited", r.retryAfterSeconds);
    else this.fail("invalid");
  }

  /** 失败后马上对一次账（不等下一个 4 秒）。 */
  private async requestResync() {
    await this.tail;
    await this.poll();
  }

  private build(): GuestView {
    const lines: DisplayLine[] = [];
    for (const l of this.server.cart.lines) {
      const o = this.overlay.get(l.id);
      const d = this.deltas.get(l.id);
      const quantity = clamp((o ? o.qty : l.quantity) + (d ? d.unsent + d.sent : 0));
      if (quantity > 0) lines.push({ ...l, quantity, pending: false, flagged: this.flagged.has(l.id), wasCents: this.was.get(l.id) ?? null });
    }
    for (const p of this.adds) {
      if (p.quantity > 0)
        lines.push({
          id: p.tempId,
          itemId: p.itemId,
          name: p.name,
          options: p.options,
          quantity: p.quantity,
          note: p.note,
          unitPriceCents: p.unitPriceCents,
          problem: null,
          pending: true,
          flagged: false,
          wasCents: null,
        });
    }
    const orderable = lines.filter((l) => !l.problem);
    const qtyByItem: Record<number, number> = {};
    for (const l of orderable) qtyByItem[l.itemId] = (qtyByItem[l.itemId] ?? 0) + l.quantity;
    return {
      lines,
      count: orderable.reduce((n, l) => n + l.quantity, 0),
      problemCount: lines.length - orderable.length,
      subtotalCents: orderable.reduce((n, l) => n + (l.unitPriceCents ?? 0) * l.quantity, 0),
      orders: this.server.orders,
      qtyByItem,
      soldOut: Object.fromEntries(this.server.availability.map(([id, s]) => [id, s === 1])),
      price: Object.fromEntries(this.server.availability.map(([id, , cents]) => [id, cents])),
      menu: this.server.menu,
      requests: [
        ...this.server.requests.filter((r) => !this.asking.has(r.kind)),
        ...[...this.asking].flatMap(([kind, on]): GuestRequest[] => (on ? [{ kind, status: "waiting" }] : [])),
      ],
      closed: this.closed,
      offline: this.offline,
      busy: this.inflight > 0,
      notice: this.notice,
      submit: this.submitPhase,
    };
  }
}
