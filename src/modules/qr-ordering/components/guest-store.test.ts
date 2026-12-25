import { describe, expect, test, vi } from "vitest";
import { POLL_TIMEOUT_MS } from "@/lib/use-poll";
import type { CartLineView } from "../cart";
import type { GuestCart, GuestDish, GuestRequest, GuestState, ServiceMark } from "../guest-types";
import { GuestStore, guestApi, retrying, type GuestActions, type PollResult } from "./guest-store";

// 用一个内存里的假服务端驱动 GuestStore：不连数据库，只验证乐观更新、串行发送、轮询合并、重试和幂等键。

const tea: GuestDish = { id: 1, name: { en: "Tea" }, description: {}, imageUrl: null, priceCents: 200, soldOut: false, optionGroups: [], spiceLevel: null, tags: [], allergens: [] };
const rice: GuestDish = {
  id: 2,
  name: { en: "Rice" },
  spiceLevel: null,
  tags: [],
  allergens: [],
  description: {},
  imageUrl: null,
  priceCents: 680,
  soldOut: false,
  optionGroups: [
    { id: "sp", name: { en: "Spice" }, minSelect: 1, maxSelect: 1, options: [{ id: "mild", name: { en: "Mild" }, priceDeltaCents: 0 }, { id: "hot", name: { en: "Hot" }, priceDeltaCents: 50 }] },
  ],
};
const dishes = [tea, rice];

class FakeServer {
  lines: CartLineView[] = [];
  version = 0;
  nextId = 1;
  calls: string[] = [];
  keys = new Set<string>();
  batches = 0;
  /** 下一次调用抛网络错误的次数。 */
  failNext = 0;
  /** 让下一次调用挂起，直到 release()。 */
  hold: Promise<void> | null = null;
  release = () => {};
  closed = false;

  cart = (): GuestCart => ({
    version: this.version,
    lines: this.lines.map((l) => ({ ...l })),
    subtotalCents: this.lines.reduce((n, l) => n + (l.unitPriceCents ?? 0) * l.quantity, 0),
  });
  state = (): GuestState => ({ cart: this.cart(), orders: [], availability: dishes.map((d) => [d.id, d.soldOut ? 1 : 0, d.priceCents]), requests: [...this.requests], menu: "" });
  requests: GuestRequest[] = [];
  marks: ServiceMark[] = [];

  private async enter(name: string) {
    this.calls.push(name);
    if (this.failNext > 0) {
      this.failNext--;
      throw new Error("network");
    }
    if (this.hold) await this.hold;
  }
  pause() {
    this.hold = new Promise<void>((r) => (this.release = () => { this.hold = null; r(); }));
  }

  actions: GuestActions = {
    add: async (_t, input) => {
      await this.enter(`add:${input.itemId}x${input.quantity}`);
      if (this.closed) return { ok: false, reason: "closed" };
      if (!this.keys.has(input.clientKey)) {
        this.keys.add(input.clientKey);
        const d = dishes.find((x) => x.id === input.itemId)!;
        const delta = (input.options.sp ?? []).includes("hot") ? 50 : 0;
        this.lines.push({ id: this.nextId++, itemId: d.id, name: d.name, options: [], quantity: input.quantity, note: input.note ?? null, unitPriceCents: d.priceCents + delta, problem: null });
        this.version++;
      }
      return { ok: true, cart: this.cart() };
    },
    setQuantity: async (_t, lineId, quantity) => {
      await this.enter(`qty:${lineId}=${quantity}`);
      if (this.closed) return { ok: false, reason: "closed" };
      const line = this.lines.find((l) => l.id === lineId);
      if (line) {
        if (quantity === 0) this.lines = this.lines.filter((l) => l !== line);
        else line.quantity = quantity;
        this.version++;
      }
      return { ok: true, cart: this.cart() };
    },
    changeQuantity: async (_t, lineId, delta, key) => {
      await this.enter(`delta:${lineId}${delta > 0 ? "+" : ""}${delta}`);
      if (this.closed) return { ok: false, reason: "closed" };
      const line = this.lines.find((l) => l.id === lineId);
      if (line && !this.keys.has(key)) {
        this.keys.add(key);
        const next = Math.min(20, line.quantity + delta);
        if (next <= 0) this.lines = this.lines.filter((l) => l !== line);
        else line.quantity = next;
        this.version++;
      }
      return { ok: true, cart: this.cart() };
    },
    submit: async (_t, input) => {
      await this.enter(`submit:v${input.expectedVersion}`);
      if (this.keys.has(input.idempotencyKey)) return { ok: true, seq: this.batches, replayed: true, cart: this.cart(), orders: [] };
      if (input.expectedVersion !== this.version) return { ok: false, reason: "stale", cart: this.cart() };
      const seen = new Map(input.seenPrices);
      if (this.lines.some((l) => (seen.get(l.id) ?? l.unitPriceCents) !== l.unitPriceCents)) return { ok: false, reason: "price_changed", cart: this.cart() };
      this.keys.add(input.idempotencyKey);
      this.batches++;
      this.lines = [];
      this.version++;
      return { ok: true, seq: this.batches, replayed: false, cart: this.cart(), orders: [] };
    },
    service: async (_t, kind, on, mark) => {
      this.marks.push(mark);
      await this.enter(`service:${kind}:${on}`);
      if (this.closed) return { ok: false, reason: "closed" };
      this.requests = this.requests.filter((r) => r.kind !== kind);
      if (on) this.requests.push({ kind, status: "waiting" });
      return { ok: true, requests: [...this.requests] };
    },
  };
}

let k = 0;
function make(server = new FakeServer(), poll: () => Promise<PollResult> = async () => ({ status: "ok", state: server.state() })) {
  const store = new GuestStore({ token: "tok", initial: server.state(), actions: server.actions, fetchState: poll, newKey: () => `key${k++}`, sleep: async () => {} });
  return { store, server };
}
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("GuestStore", () => {
  test("taps made before the first request leaves are folded into one add", async () => {
    const { store, server } = make();
    store.bumpSimple(tea, 1);
    store.bumpSimple(tea, 1);
    store.bumpSimple(tea, 1);
    expect(store.getSnapshot()).toMatchObject({ count: 3, subtotalCents: 600, qtyByItem: { 1: 3 } }); // 马上显示，不等网络
    await settle();
    expect(server.calls).toEqual(["add:1x3"]);
    expect(server.lines).toHaveLength(1);
    expect(store.getSnapshot()).toMatchObject({ count: 3, busy: false });
  });

  test("taps made while the add is in flight are sent afterwards as a quantity change on the new line", async () => {
    const server = new FakeServer();
    const { store } = make(server);
    server.pause();
    store.bumpSimple(tea, 1);
    await settle();
    store.bumpSimple(tea, 1);
    store.bumpSimple(tea, 1);
    expect(store.getSnapshot().qtyByItem[1]).toBe(3);
    server.release();
    await settle();
    expect(server.calls).toEqual(["add:1x1", "delta:1+2"]);
    expect(server.lines[0]!.quantity).toBe(3);
    expect(store.getSnapshot().qtyByItem[1]).toBe(3);
  });

  test("+/- on a line sends deltas, so another phone's taps on the same line add up instead of being overwritten", async () => {
    const server = new FakeServer();
    const { store } = make(server);
    store.bumpSimple(tea, 1);
    await settle();
    await store.poll();
    server.lines[0]!.quantity = 2; // 同桌另一部手机刚把它点到 2，这边还没同步
    server.version++;
    store.changeLine(1, 1);
    store.changeLine(1, 1); // 连点：合并成一次 +2
    await settle();
    expect(server.calls.slice(1)).toEqual(["delta:1+2"]);
    expect(server.lines[0]!.quantity).toBe(4); // 2 + 2，不是被覆盖成 3
    expect(store.getSnapshot().qtyByItem[1]).toBe(4);
  });

  test("a delta retried after a network error is applied once (same change key)", async () => {
    const server = new FakeServer();
    const { store } = make(server);
    store.bumpSimple(tea, 1);
    await settle();
    // 第一次请求其实已经到了服务端、只是回包丢了：用同一个 key 重试，服务端不再加
    const real = server.actions.changeQuantity;
    let first = true;
    server.actions.changeQuantity = async (...args) => {
      const r = await real(...args);
      if (first) {
        first = false;
        throw new Error("lost response");
      }
      return r;
    };
    store.changeLine(1, 1);
    await settle();
    expect(server.lines[0]!.quantity).toBe(2);
    expect(store.getSnapshot()).toMatchObject({ count: 2, notice: null });
  });

  test("minus on a quantity-1 line removes it", async () => {
    const server = new FakeServer();
    const { store } = make(server);
    store.bumpSimple(tea, 1);
    await settle();
    store.changeLine(1, -1);
    expect(store.getSnapshot().lines).toEqual([]);
    await settle();
    expect(server.lines).toEqual([]);
  });

  test("tapping down to zero before anything was sent sends nothing", async () => {
    const { store, server } = make();
    store.bumpSimple(tea, 1);
    store.bumpSimple(tea, -1);
    await settle();
    expect(server.calls).toEqual([]);
    expect(store.getSnapshot().lines).toEqual([]);
  });

  test("a poll that returns while changes are in flight does not wipe the optimistic state", async () => {
    const server = new FakeServer();
    const stale = server.state(); // 同桌另一台手机看到的是「还没加」
    const { store } = make(server, async () => ({ status: "ok", state: stale }));
    server.pause();
    store.bumpSimple(tea, 1);
    await settle();
    await store.poll(); // 在途时回来：丢弃
    expect(store.getSnapshot().count).toBe(1);
    server.release();
    await settle();
    expect(store.getSnapshot().busy).toBe(false);
    await store.poll(); // 没有改动在途了：这次才采纳（这里的假轮询故意返回旧快照）
    expect(store.getSnapshot().count).toBe(0);
  });

  test("a poll that started before a change finished is discarded even if it returns later", async () => {
    const server = new FakeServer();
    let answer!: (r: PollResult) => void;
    const { store } = make(server, () => new Promise<PollResult>((r) => (answer = r)));
    const before = server.state();
    const polling = store.poll();
    store.bumpSimple(tea, 1);
    await settle(); // 改动已完成
    answer({ status: "ok", state: before });
    await polling;
    expect(store.getSnapshot().count).toBe(1);
  });

  test("another phone's additions show up on the next poll", async () => {
    const server = new FakeServer();
    const { store } = make(server);
    server.lines.push({ id: 99, itemId: 1, name: tea.name, options: [], quantity: 2, note: null, unitPriceCents: 200, problem: null });
    server.version++;
    await store.poll();
    expect(store.getSnapshot()).toMatchObject({ count: 2, subtotalCents: 400 });
  });

  test("a failed change is rolled back and explained; a flaky network is retried with the same keys", async () => {
    const server = new FakeServer();
    const { store } = make(server);
    server.failNext = 2; // 前两次失败，第三次成功
    store.bumpSimple(tea, 1);
    await settle();
    expect(server.calls).toEqual(["add:1x1", "add:1x1", "add:1x1"]);
    expect(server.lines).toHaveLength(1); // 同一个 clientKey，只加了一行
    expect(store.getSnapshot().notice).toBeNull();

    server.failNext = 3; // 全部失败：回滚并提示
    store.setLineQuantity(1, 5);
    expect(store.getSnapshot().count).toBe(5);
    await settle();
    expect(store.getSnapshot()).toMatchObject({ count: 1, notice: { kind: "network" } });
  });

  test("adding a dish with options shows a pending line with the live price, then the confirmed line", async () => {
    const server = new FakeServer();
    const { store } = make(server);
    server.pause();
    store.add(rice, { sp: ["hot"] }, 2);
    await settle();
    expect(store.getSnapshot()).toMatchObject({ count: 2, subtotalCents: 1460, lines: [{ pending: true, quantity: 2 }] });
    server.release();
    await settle();
    expect(store.getSnapshot().lines).toMatchObject([{ id: 1, pending: false, quantity: 2 }]);
    store.add(rice, {}, 1); // 缺必选项：不发
    expect(server.calls).toHaveLength(1);
  });

  test("submit: a stale result replaces the cart with the fresh one; sending again then works under a new key", async () => {
    const server = new FakeServer();
    const { store } = make(server);
    store.bumpSimple(tea, 1);
    await settle();
    // 同桌另一台手机在我点「发送」之前改了购物车
    server.lines[0]!.quantity = 4;
    server.version++;
    await store.submit();
    expect(store.getSnapshot().submit.phase).toBe("stale");
    expect(store.getSnapshot().lines[0]!.quantity).toBe(4); // 用返回的最新购物车覆盖，让食客确认
    await store.submit();
    expect(store.getSnapshot().submit).toMatchObject({ phase: "sent", seq: 1 });
    expect(server.batches).toBe(1);
  });

  test("submit retries after a network error reuse the idempotency key and never create two batches", async () => {
    const server = new FakeServer();
    const { store } = make(server);
    store.bumpSimple(tea, 1);
    await settle();
    server.failNext = 3;
    await store.submit();
    expect(store.getSnapshot().submit).toEqual({ phase: "error", kind: "network" });
    await store.submit(); // 用户再点一次：同一个版本 → 同一个键
    expect(store.getSnapshot().submit).toMatchObject({ phase: "sent", seq: 1 });
    expect(server.batches).toBe(1);
  });

  test("submit: a price that a poll quietly changed is pointed out first; sending again accepts it (D39)", async () => {
    const server = new FakeServer();
    const { store } = make(server);
    store.bumpSimple(tea, 1);
    await settle();
    server.lines[0]!.unitPriceCents = 260;
    await store.poll();
    expect(store.getSnapshot().subtotalCents).toBe(260); // 屏幕上已经悄悄变成新价
    await store.submit();
    expect(store.getSnapshot().submit.phase).toBe("price_changed");
    expect(store.getSnapshot().lines[0]).toMatchObject({ unitPriceCents: 260, wasCents: 200 });
    expect(server.batches).toBe(0);
    await store.submit();
    expect(store.getSnapshot().submit).toMatchObject({ phase: "sent", seq: 1 });
  });

  test("submit: a dish added at an out-of-date price is pointed out too", async () => {
    const server = new FakeServer();
    const { store } = make(server);
    tea.priceCents = 230; // 服务端已经改价，手机上还是 2.00
    try {
      store.bumpSimple({ ...tea, priceCents: 200 }, 1);
      await settle();
      await store.submit();
      expect(store.getSnapshot().lines[0]).toMatchObject({ unitPriceCents: 230, wasCents: 200 });
      store.changeLine(store.getSnapshot().lines[0]!.id, 1); // 看过新价又加了一份：提醒收起，也不再重复提醒
      await settle();
      expect(store.getSnapshot().lines[0]!.wasCents).toBeNull();
      await store.submit();
      expect(store.getSnapshot().submit.phase).toBe("sent");
    } finally {
      tea.priceCents = 200;
    }
  });

  test("a closed table (from a poll or an action) switches the page to the closed state", async () => {
    const closedPoll = make(new FakeServer(), async () => ({ status: "closed" }));
    await closedPoll.store.poll();
    expect(closedPoll.store.getSnapshot().closed).toBe(true);

    const server = new FakeServer();
    const { store } = make(server);
    server.closed = true;
    store.bumpSimple(tea, 1);
    await settle();
    expect(store.getSnapshot().closed).toBe(true);
  });

  test("two failed polls in a row show the offline hint; one success clears it", async () => {
    let ok = false;
    const server = new FakeServer();
    const { store } = make(server, async () => (ok ? { status: "ok", state: server.state() } : { status: "error" }));
    await store.poll();
    expect(store.getSnapshot().offline).toBe(false);
    await store.poll();
    expect(store.getSnapshot().offline).toBe(true);
    ok = true;
    await store.poll();
    expect(store.getSnapshot().offline).toBe(false);
  });

  test("problem lines are shown but excluded from the count and subtotal", async () => {
    const server = new FakeServer();
    server.lines.push({ id: 7, itemId: 1, name: tea.name, options: [], quantity: 2, note: null, unitPriceCents: null, problem: "soldOut" });
    const { store } = make(server);
    expect(store.getSnapshot()).toMatchObject({ count: 0, problemCount: 1, subtotalCents: 0, lines: [{ id: 7 }] });
    store.setLineQuantity(7, 0);
    await settle();
    expect(store.getSnapshot().lines).toEqual([]);
  });

  test("the same dish with different notes stays separate; + adds to the plain line, − takes a noted one when nothing else is left", async () => {
    const server = new FakeServer();
    const { store } = make(server);
    store.add(tea, {}, 1, "  less ice  ");
    store.add(tea, {}, 1, "no sugar");
    expect(store.getSnapshot().lines.map((l) => l.note)).toEqual(["less ice", "no sugar"]);
    await settle();
    store.bumpSimple(tea, 1); // 没有不带备注的行：新加一行
    await settle();
    store.bumpSimple(tea, 1);
    await settle();
    expect(server.lines.map((l) => [l.note, l.quantity])).toEqual([["less ice", 1], ["no sugar", 1], [null, 2]]);
    store.bumpSimple(tea, -1);
    store.bumpSimple(tea, -1);
    store.bumpSimple(tea, -1); // 普通行没了，减最后一行带备注的
    await settle();
    expect(server.lines.map((l) => [l.note, l.quantity])).toEqual([["less ice", 1]]);
    expect(store.getSnapshot().qtyByItem[tea.id]).toBe(1);
  });

  test("a note of only spaces is no note: the line stays a plain one", async () => {
    const server = new FakeServer();
    const { store } = make(server);
    store.add(tea, {}, 1, " \n\u3000 ");
    store.bumpSimple(tea, 1);
    await settle();
    expect(server.lines).toMatchObject([{ note: null, quantity: 2 }]);
  });

  test("calling staff shows at once, double taps send once, a stale poll doesn't undo it, failure rolls back", async () => {
    const server = new FakeServer();
    const stale = server.state();
    const { store } = make(server, async () => ({ status: "ok", state: stale }));
    server.pause();
    store.service("water", true);
    store.service("water", true);
    expect(store.getSnapshot().requests).toEqual([{ kind: "water", status: "waiting" }]);
    await settle();
    await store.poll();
    expect(store.getSnapshot().requests).toHaveLength(1);
    server.release();
    await settle();
    expect(server.calls).toEqual(["service:water:true"]);
    expect(store.getSnapshot().requests).toHaveLength(1);

    server.failNext = 3;
    store.service("water", false);
    expect(store.getSnapshot().requests).toEqual([]);
    await settle();
    expect(store.getSnapshot()).toMatchObject({ notice: { kind: "network" } });
  });

  test("call numbers: taken when tapped, kept on retry, continued after a reload, memory only when storage is broken", async () => {
    const stored = new Map([["service-mark:reload-tok", JSON.stringify({ clientId: "phone-from-before", seq: 41 })]]);
    vi.stubGlobal("sessionStorage", { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v) });
    const open = (token: string) => {
      const server = new FakeServer();
      const store = new GuestStore({ token, initial: server.state(), actions: server.actions, fetchState: async () => ({ status: "ok", state: server.state() }), newKey: () => `key${k++}`, sleep: async () => {} });
      return { server, store };
    };

    const { server, store } = open("reload-tok"); // 刷新后的页面：接着存下的号数
    server.failNext = 1;
    store.service("water", true);
    store.service("water", false);
    await settle();
    expect(server.marks).toEqual([42, 42, 43].map((seq) => ({ clientId: "phone-from-before", seq })));
    expect(JSON.parse(stored.get("service-mark:reload-tok")!)).toMatchObject({ seq: 43 });

    const broken = () => {
      throw new Error("blocked");
    };
    vi.stubGlobal("sessionStorage", { getItem: broken, setItem: broken });
    const blocked = open("blocked-tok");
    blocked.store.service("help", true);
    await settle();
    blocked.store.service("help", false);
    await settle();
    expect(blocked.server.marks.map((m) => m.seq)).toEqual([1, 2]);
    expect(blocked.server.marks[1]!.clientId).toBe(blocked.server.marks[0]!.clientId);
    vi.unstubAllGlobals();
  });

  test("submit reached the server but every reply was lost: the next poll turns the error into 'sent', one batch", async () => {
    const server = new FakeServer();
    const { store } = make(server);
    store.bumpSimple(tea, 1);
    await settle();
    const real = server.actions.submit;
    let lost = 3;
    server.actions.submit = async (...args) => {
      const r = await real(...args);
      if (lost-- > 0) throw new Error("lost response");
      return r;
    };
    await store.submit();
    expect(store.getSnapshot().submit).toEqual({ phase: "error", kind: "network" });
    await store.poll();
    await settle();
    expect(server.batches).toBe(1);
    expect(store.getSnapshot()).toMatchObject({ lines: [], submit: { phase: "sent", seq: 1 } });
  });

  test("submit never arrived and the cart has since changed: the poll drops the error without claiming 'sent'", async () => {
    const server = new FakeServer();
    const { store } = make(server);
    store.bumpSimple(tea, 1);
    await settle();
    server.failNext = 3;
    await store.submit();
    server.lines[0]!.quantity = 4; // 同桌另一台手机改了购物车
    server.version++;
    await store.poll();
    await settle();
    expect(server.batches).toBe(0);
    expect(store.getSnapshot()).toMatchObject({ count: 4, submit: { phase: "idle" } });
  });

  test("while sending, − and remove do nothing instead of being silently thrown away", async () => {
    const server = new FakeServer();
    const { store } = make(server);
    store.bumpSimple(tea, 1);
    store.bumpSimple(tea, 1);
    await settle();
    server.pause();
    const sending = store.submit();
    await settle();
    store.changeLine(1, -1);
    store.bumpSimple(tea, -1);
    store.setLineQuantity(1, 0);
    expect(store.getSnapshot().count).toBe(2);
    server.release();
    await sending;
    await settle();
    expect(server.calls).toEqual(["add:1x2", "submit:v1"]);
  });

  // 真的走 guestApi → postJson：挂起的请求到点被中断，按网络失败重试、回滚，轮询照常。
  test("a change that never returns is aborted after 8 seconds, then polls get through again", async () => {
    vi.useFakeTimers();
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException("timed out", "TimeoutError")), ms);
      return controller.signal;
    });
    const sent: string[] = [];
    let aborted = 0;
    vi.stubGlobal("fetch", (url: string, init: RequestInit) => {
      sent.push(url);
      return new Promise<Response>((_, reject) =>
        init.signal!.addEventListener("abort", () => {
          aborted++;
          reject(init.signal!.reason);
        }),
      );
    });
    try {
      const server = new FakeServer();
      server.actions = guestApi("session-key");
      const { store } = make(server);
      store.bumpSimple(tea, 1);
      await vi.advanceTimersByTimeAsync(POLL_TIMEOUT_MS * 3);
      expect(sent).toEqual(Array(3).fill("/api/t/tok/add"));
      expect(aborted).toBe(3);
      expect(store.getSnapshot()).toMatchObject({ busy: false, notice: { kind: "network" } });
      server.lines.push({ id: 99, itemId: 2, name: rice.name, options: [], quantity: 1, note: null, unitPriceCents: 680, problem: null }); // 同桌另一台手机加的
      server.version++;
      await store.poll();
      expect(store.getSnapshot().lines.map((l) => l.id)).toEqual([99]);
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
    }
  });

  test("retrying gives up at once when the login is no longer good", async () => {
    let calls = 0;
    const refused = (status: number) => () => {
      calls++;
      return Promise.reject(Object.assign(new Error(), { status }));
    };
    for (const [status, tries] of [[401, 1], [403, 1], [500, 3]]) {
      calls = 0;
      await expect(retrying(refused(status!), async () => {})).rejects.toMatchObject({ status });
      expect(calls).toBe(tries);
    }
  });
});
