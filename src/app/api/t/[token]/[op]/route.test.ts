import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { db, pool } from "@/lib/db";
import { createArea, createTable } from "@/modules/branch-tables";
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createBranch } from "@/modules/branches";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createCategory, createItem } from "@/modules/hq-menu";
import { menuCategories, menuItems } from "@/modules/hq-menu/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { closeSession, getCart, getGuestState, listOrders, openTable } from "@/modules/qr-ordering";
import { GuestStore, guestApi } from "@/modules/qr-ordering/components/guest-store"; // eslint-disable-line no-restricted-imports -- 测试要把浏览器那一头接到接口上
import { orderBatches, tableSessions } from "@/modules/qr-ordering/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { POST } from "./route";

// 食客点单的写接口：浏览器那一头（GuestStore → guestApi → postJson）直接接到 route handler 上，网络好坏由 net 决定。
type Net = "ok" | "lost" | "hang" | "offline";
/** 发出去过的请求体，用来重放「晚到的旧请求」。 */
const bodies: string[] = [];

const suffix = Math.random().toString(36).slice(2, 8);
const branchIds: number[] = [];
let categoryId = 0;
let tea = 0;
let areaId = 0;
let n = 0;
let k = 0;
const newKey = () => `guest-api-${suffix}-${k++}`;

async function table() {
  const made = await createTable(branchIds[0]!, { areaId, code: `T${n++}`, capacityMax: 4 });
  const sessionId = (await openTable(branchIds[0]!, { tableId: made.id })).id;
  const [row] = await db.select({ token: diningTables.qrToken }).from(diningTables).where(eq(diningTables.id, made.id));
  const [session] = await db.select({ key: tableSessions.guestKey }).from(tableSessions).where(eq(tableSessions.id, sessionId));
  return { token: row!.token, sessionKey: session!.key, sessionId };
}
type Table = Awaited<ReturnType<typeof table>>;

const call = (token: string, op: string, body: unknown, headers: Record<string, string> = {}) =>
  POST(
    new Request(`http://localhost/api/t/${token}/${op}`, {
      method: "POST",
      headers: { "content-type": "application/json", host: "localhost", origin: "http://localhost", "x-forwarded-for": "198.51.100.21", ...headers },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ token, op }) } as never,
  );

/** 假网络：按顺序取每个请求的遭遇，取完了就是正常。lost = 服务端办了、回应丢了；hang = 一直没回应（等浏览器中断）。 */
function network(...plan: Net[]) {
  const seen: string[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const [, , , token, op] = url.split("/");
    seen.push(op!);
    bodies.push(init.body as string);
    const mode = plan.shift() ?? "ok";
    if (mode === "offline") throw new TypeError("Failed to fetch");
    if (mode === "hang") return new Promise<Response>((_, reject) => init.signal!.addEventListener("abort", () => reject(init.signal!.reason)));
    const res = await call(token!, op!, JSON.parse(init.body as string));
    if (mode === "lost") throw new TypeError("Failed to fetch");
    return res;
  });
  return seen;
}

/** 打开一次点单页：购物车从服务端读，键是新的（刷新页面就是再调一次）。 */
async function openPage(at: Table) {
  const initial = await getGuestState(at.sessionId, branchIds[0]!);
  const store = new GuestStore({ token: at.token, initial, actions: guestApi(at.sessionKey), fetchState: async () => ({ status: "ok", state: await getGuestState(at.sessionId, branchIds[0]!) }), newKey, sleep: async () => {} });
  const dish = { id: tea, name: { en: "Tea" }, description: {}, imageUrl: null, priceCents: 200, soldOut: false, optionGroups: [], spiceLevel: null, tags: [], allergens: [] };
  const add = async () => {
    store.bumpSimple(dish, 1);
    await vi.waitFor(() => expect(store.getSnapshot().busy).toBe(false));
  };
  return { store, add };
}

const cups = async (at: Table) => (await getCart(at.sessionId)).lines.reduce((sum, l) => sum + l.quantity, 0);
const batches = async (at: Table) => (await listOrders(at.sessionId)).map((b) => b.lines.reduce((sum, l) => sum + l.quantity, 0));

beforeAll(async () => {
  categoryId = (await createCategory({ name: { en: `Guest API ${suffix}` } })).id;
  tea = (await createItem({ categoryId, name: { en: "Tea" }, priceCents: 200 })).id;
  branchIds.push((await createBranch({ slug: `guest-api-${suffix}`, name: { en: "Guest API" } })).id);
  areaId = (await createArea(branchIds[0]!, { name: { en: "Hall" } })).id;
});

afterEach(() => {
  bodies.length = 0;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

afterAll(async () => {
  await db.execute(sql`delete from service_requests where branch_id = ${branchIds[0]}`);
  await db.delete(orderBatches).where(inArray(orderBatches.branchId, branchIds));
  await db.delete(tableSessions).where(inArray(tableSessions.branchId, branchIds));
  const tables = await db.select({ id: diningTables.id }).from(diningTables).where(inArray(diningTables.branchId, branchIds));
  await db.delete(tableBlocks).where(inArray(tableBlocks.tableId, tables.map((t) => t.id)));
  await db.delete(diningTables).where(inArray(diningTables.branchId, branchIds));
  await db.delete(branches).where(inArray(branches.id, branchIds));
  await db.delete(menuItems).where(inArray(menuItems.id, [tea]));
  await db.delete(menuCategories).where(inArray(menuCategories.id, [categoryId]));
  await pool.end();
});

describe("POST /api/t/[token]/[op]", () => {
  test("cross-site, non-JSON and unknown operations are refused and write nothing", async () => {
    const at = await table();
    const body = { sessionKey: at.sessionKey, input: { itemId: tea, options: {}, quantity: 1, clientKey: newKey() } };
    expect((await call(at.token, "add", body, { origin: "http://evil.test" })).status).toBe(403);
    expect((await call(at.token, "add", body, { "content-type": "text/plain" })).status).toBe(415);
    expect((await call(at.token, "constructor", body)).status).toBe(404);
    expect(await cups(at)).toBe(0);
    const ok = await call(at.token, "add", body);
    expect([ok.status, ok.headers.get("cache-control")]).toEqual([200, "no-store"]);
    expect(await cups(at)).toBe(1);
  });

  test("a missing, wrong or previous party's sessionKey is closed, and so is a closed table", async () => {
    const at = await table();
    const other = await table();
    const input = () => ({ itemId: tea, options: {}, quantity: 1, clientKey: newKey() });
    for (const sessionKey of [undefined, null, 5, "", other.sessionKey])
      expect(await (await call(at.token, "add", { sessionKey, input: input() })).json()).toEqual({ ok: false, reason: "closed" });
    expect(await cups(at)).toBe(0);
    await closeSession(branchIds[0]!, at.sessionId);
    expect(await (await call(at.token, "add", { sessionKey: at.sessionKey, input: input() })).json()).toEqual({ ok: false, reason: "closed" });
  });

  test("rate limits still apply and are answered as a reason", async () => {
    const at = await table();
    const results: unknown[] = [];
    for (let i = 0; i < 11; i++) results.push(await (await call(at.token, "service", { sessionKey: at.sessionKey, kind: "water", on: i % 2 === 0, clientId: `flood-${suffix}`, seq: i + 1 })).json());
    expect(results.slice(0, 10).every((r) => (r as { ok: boolean }).ok)).toBe(true);
    expect(results[10]).toMatchObject({ ok: false, reason: "rate_limited" });
  });

  test("call and cancel carry rising numbers: an old request arriving late is ignored, other phones are not affected", async () => {
    const at = await table();
    const page = await openPage(at);
    network();
    const waiting = async () => (await getGuestState(at.sessionId, branchIds[0]!)).requests.map((r) => r.kind);
    const tap = async (on: boolean) => {
      page.store.service("water", on);
      await vi.waitFor(() => expect(page.store.getSnapshot().busy).toBe(false));
    };
    const replay = async (body: string) => (await call(at.token, "service", JSON.parse(body))).json();

    await tap(true);
    await tap(false);
    // 撤回之后，之前那次呼叫才到：不能又叫起来，回的是当前状态
    expect(await replay(bodies[0]!)).toEqual({ ok: true, requests: [] });
    expect(await waiting()).toEqual([]);
    await tap(true);
    // 重新呼叫之后，之前那次撤回才到：不能把新的撤掉
    expect(await replay(bodies[1]!)).toMatchObject({ ok: true, requests: [{ kind: "water", status: "waiting" }] });
    expect(await waiting()).toEqual(["water"]);
    expect(bodies.map((b) => (JSON.parse(b) as { seq: number }).seq).filter((seq, i, all) => all.indexOf(seq) === i)).toEqual([1, 2, 3]);

    // 另一台手机从 1 数起，照样生效
    const other = { sessionKey: at.sessionKey, kind: "water", clientId: `other-phone-${suffix}` };
    await call(at.token, "service", { ...other, on: false, seq: 1 });
    expect(await waiting()).toEqual([]);
    await call(at.token, "service", { ...other, on: true, seq: 2 });
    expect(await waiting()).toEqual(["water"]);
  });

  test("a call without a usable clientId and seq is invalid and writes nothing", async () => {
    const at = await table();
    const good = { sessionKey: at.sessionKey, kind: "help", on: true, clientId: `phone-${suffix}`, seq: 1 };
    for (const bad of [{ clientId: undefined }, { clientId: "short" }, { clientId: "a".repeat(65) }, { seq: undefined }, { seq: 0 }, { seq: "2" }, { seq: 2_147_483_648 }])
      expect(await (await call(at.token, "service", { ...good, ...bad })).json()).toEqual({ ok: false, reason: "invalid" });
    expect((await getGuestState(at.sessionId, branchIds[0]!)).requests).toEqual([]);
    expect(await (await call(at.token, "service", good)).json()).toMatchObject({ ok: true, requests: [{ kind: "help" }] });
  });

  test("the server did it but the reply was lost: the automatic retry adds one cup and sends one order", async () => {
    const at = await table();
    const page = await openPage(at);
    const seen = network("lost");
    await page.add();
    expect(await cups(at)).toBe(1);
    network("lost");
    await page.store.submit();
    expect(page.store.getSnapshot().submit).toEqual({ phase: "sent", seq: 1 });
    expect(await batches(at)).toEqual([1]);
    expect(seen).toEqual(["add", "add"]);
  });

  test("every reply lost, then the page is reloaded and Send tapped again: still one order", async () => {
    const at = await table();
    const before = await openPage(at);
    network();
    await before.add();
    const stale = (await getCart(at.sessionId)).version;
    network("lost", "lost", "lost");
    await before.store.submit();
    expect(before.store.getSnapshot().submit).toEqual({ phase: "error", kind: "network" });
    network();
    const after = await openPage(at); // 刷新：购物车是空的
    await after.store.submit();
    expect(after.store.getSnapshot().submit).toEqual({ phase: "empty" });
    // 刷新前的画面（旧版本）带着新键再发，也下不出第二单
    expect(await (await call(at.token, "submit", { sessionKey: at.sessionKey, input: { expectedVersion: stale, idempotencyKey: newKey() } })).json()).toMatchObject({ ok: false, reason: "stale" });
    expect(await batches(at)).toEqual([1]);
  });

  test("a request that never answers is aborted and retried; the page carries on", async () => {
    const at = await table();
    const page = await openPage(at);
    vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException("timed out", "TimeoutError")), 30);
      return controller.signal;
    });
    network("hang");
    await page.add(); // 第一次一直没回应，重试送到
    expect(await cups(at)).toBe(1);
    network("hang", "hang", "hang");
    await page.store.submit();
    expect(page.store.getSnapshot()).toMatchObject({ busy: false, submit: { phase: "error", kind: "network" } });
    expect(await batches(at)).toEqual([]);
    network();
    await page.store.submit(); // 超时后直接再点
    expect(await batches(at)).toEqual([1]);
  });

  test("offline, then back: nothing is half done, and the next tap sends once", async () => {
    const at = await table();
    const page = await openPage(at);
    network("offline", "offline", "offline");
    await page.add();
    expect(page.store.getSnapshot()).toMatchObject({ notice: { kind: "network" }, lines: [] });
    expect(await cups(at)).toBe(0);
    network();
    await page.add();
    network("offline", "offline", "offline");
    await page.store.submit();
    network();
    await page.store.submit();
    expect(await batches(at)).toEqual([1]);
  });

  test("double taps and simultaneous requests: one order", async () => {
    const at = await table();
    const page = await openPage(at);
    const seen = network();
    await page.add();
    await Promise.all([page.store.submit(), page.store.submit(), page.store.submit()]);
    expect(seen.filter((op) => op === "submit")).toHaveLength(1);
    await page.add();
    const version = (await getCart(at.sessionId)).version;
    const same = newKey();
    await Promise.all([same, same, newKey()].map((idempotencyKey) => call(at.token, "submit", { sessionKey: at.sessionKey, input: { expectedVersion: version, idempotencyKey } })));
    expect(await batches(at)).toEqual([1, 1]);
  });
});
