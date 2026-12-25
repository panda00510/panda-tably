import { inArray } from "drizzle-orm";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { GET as getOrders, POST as postOrder } from "@/app/api/branch/[branchId]/orders/route";
import { db, pool } from "@/lib/db";
import { createStaff, type Staff } from "@/modules/auth";
import { staffUsers } from "@/modules/auth/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { login } from "@/modules/auth/service"; // eslint-disable-line no-restricted-imports -- 测试要真实会话
import { createArea, createTable } from "@/modules/branch-tables";
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createBranch } from "@/modules/branches";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createCategory, createItem } from "@/modules/hq-menu";
import { menuCategories, menuItems } from "@/modules/hq-menu/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { addCartLine, closeSession, listOrders, listStaffOrders, markLineServed, openTable, submitCart, type StaffOrderInput } from "@/modules/qr-ordering";
import { orderBatches, tableSessions } from "@/modules/qr-ordering/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据

// 桌台面板的轮询接口、代点接口（D35）和 server action（退菜 D34）：真实的登录会话和权限检查，只把 cookie 和跳转换成假的。
const session = vi.hoisted(() => ({ token: "" }));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => (session.token ? { value: session.token } : undefined) }),
  headers: async () => new Headers(),
}));
vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  redirect: () => {
    throw new Error("NEXT_REDIRECT");
  },
  forbidden: () => {
    throw new Error("NEXT_FORBIDDEN");
  },
}));
const { cancelDishAction, loadStaffMenuAction } = await import("./actions");

const suffix = Math.random().toString(36).slice(2, 8);
const branchIds: number[] = [];
const staffIds: number[] = [];
const tokens: Record<"staff" | "manager" | "outsider", string> = { staff: "", manager: "", outsider: "" };
let categoryId = 0;
let tea = 0;
let n = 0;
const key = () => `oa-${suffix}-${n++}`;
let branchId = 0;
let sessionId = 0;
let lineId = 0;

async function account(label: keyof typeof tokens, role: Staff["role"], branch: number) {
  const email = `${label}-${suffix}@panda.test`;
  const password = `pw-${suffix}-${suffix}`;
  staffIds.push((await createStaff({ email, name: label, password, role, branchId: branch })).id);
  const r = await login(email, password, `test-${suffix}`);
  if (!r.ok) throw new Error(r.reason);
  tokens[label] = r.token;
}

beforeAll(async () => {
  categoryId = (await createCategory({ name: { en: `Orders action test ${suffix}` } })).id;
  tea = (await createItem({ categoryId, name: { en: "Tea" }, priceCents: 200 })).id;
  for (const i of [0, 1]) branchIds.push((await createBranch({ slug: `oa-${suffix}-${i}`, name: { en: "Orders action test" } })).id);
  branchId = branchIds[0]!;
  await account("staff", "branch_staff", branchId);
  await account("manager", "branch_manager", branchId);
  await account("outsider", "branch_manager", branchIds[1]!);
  const table = await createTable(branchId, { areaId: (await createArea(branchId, { name: { en: "Hall" } })).id, code: "T1", capacityMax: 4 });
  sessionId = (await openTable(branchId, { tableId: table.id })).id;
  const cart = await addCartLine(sessionId, { itemId: tea, quantity: 3, clientKey: key() });
  await submitCart(sessionId, { expectedVersion: cart.version, idempotencyKey: key() });
  lineId = (await listOrders(sessionId))[0]!.lines[0]!.id;
});

afterAll(async () => {
  await db.delete(orderBatches).where(inArray(orderBatches.branchId, branchIds));
  await db.delete(tableSessions).where(inArray(tableSessions.branchId, branchIds));
  const tables = await db.select({ id: diningTables.id }).from(diningTables).where(inArray(diningTables.branchId, branchIds));
  if (tables.length) await db.delete(tableBlocks).where(inArray(tableBlocks.tableId, tables.map((t) => t.id)));
  await db.delete(diningTables).where(inArray(diningTables.branchId, branchIds));
  await db.delete(staffUsers).where(inArray(staffUsers.id, staffIds));
  await db.delete(branches).where(inArray(branches.id, branchIds));
  await db.delete(menuItems).where(inArray(menuItems.id, [tea]));
  await db.delete(menuCategories).where(inArray(menuCategories.id, [categoryId]));
  await pool.end();
});

const cancel = (expectedRemaining: number, branch = branchId) =>
  cancelDishAction(branch, sessionId, { lineId, quantity: 1, expectedRemaining, reason: "wrong_order", requestKey: key() });

async function loadOrders(branch: number) {
  const res = await getOrders(new Request(`http://test/x?session=${sessionId}`), { params: Promise.resolve({ branchId: String(branch) }) });
  return { status: res.status, ...(await res.json()) };
}

const post = (branch: number, body: unknown, headers: Record<string, string> = {}) =>
  postOrder(
    new Request("http://test/x", { method: "POST", headers: { "content-type": "application/json", host: "test", origin: "http://test", ...headers }, body: JSON.stringify(body) }),
    { params: Promise.resolve({ branchId: String(branch) }) },
  );
const submit = async (branch: number, session: unknown, input: StaffOrderInput) => (await post(branch, { sessionId: session, ...input })).json();

describe("table panel actions", () => {
  test("not signed in, or signed in at another branch: nothing is read or changed", async () => {
    session.token = "";
    expect(await loadOrders(branchId)).toEqual({ status: 401, error: "unauthorized" });
    await expect(cancel(3)).rejects.toThrow("NEXT_REDIRECT");
    session.token = tokens.outsider;
    expect(await loadOrders(branchId)).toEqual({ status: 403, error: "forbidden" });
    await expect(cancel(3)).rejects.toThrow("NEXT_FORBIDDEN");
    // 用自己的门店号去碰别店的桌：按不存在处理
    expect(await loadOrders(branchIds[1]!)).toMatchObject({ status: 200, orders: [] });
    expect(await cancel(3, branchIds[1]!)).toMatchObject({ ok: false, error: "not_found", view: { orders: [] } });
    expect((await listOrders(sessionId))[0]!.lines[0]).toMatchObject({ cancelled: 0 });
  });

  test("reading the orders does not wait for whoever holds the session row (ordering, paying)", async () => {
    const holder = new Client({ connectionString: process.env.DATABASE_URL });
    await holder.connect();
    try {
      await holder.query("begin");
      await holder.query("select id from table_sessions where id = $1 for update", [sessionId]);
      expect(await listStaffOrders(branchId, sessionId)).toHaveLength(1);
    } finally {
      await holder.end(); // 断开连接即回滚，锁放掉
    }
  });

  test("any staff cancels what isn't served yet, and who did it is taken from the login", async () => {
    session.token = tokens.staff;
    expect(await loadOrders(branchId)).toMatchObject({ canCancelServed: false, orders: [{ seq: 1, byStaff: false }] });
    expect(await cancel(3)).toMatchObject({ ok: true, view: { orders: [{ lines: [{ remaining: 2 }] }] } });
    expect((await listOrders(sessionId))[0]!.lines[0]!.cancellations[0]!.cancelledBy).toBe(staffIds[0]);
  });

  test("staff ordering: only for this branch, recorded under the login, one batch per key", async () => {
    const order = () => ({ items: [{ itemId: tea, options: {}, quantity: 1 }], idempotencyKey: key() });
    const status = async (res: Promise<Response>) => (await res).status;
    session.token = "";
    expect(await status(post(branchId, { sessionId, ...order() }))).toBe(401);
    session.token = tokens.outsider;
    await expect(loadStaffMenuAction(branchId)).rejects.toThrow("NEXT_FORBIDDEN");
    expect(await status(post(branchId, { sessionId, ...order() }))).toBe(403);
    expect(await submit(branchIds[1]!, sessionId, order())).toEqual({ ok: false, reason: "not_found" });

    session.token = tokens.staff;
    expect(await status(post(branchId, { sessionId, ...order() }, { origin: "http://evil.test" }))).toBe(403);
    expect(await submit(branchId, sessionId, { items: [], idempotencyKey: key() })).toEqual({ ok: false, reason: "invalid" });
    expect(await submit(branchId, "1", order())).toEqual({ ok: false, reason: "invalid" });
    // 同时到的、超时后重发的同一单只下一次；请求里自称是谁不算数
    const same = { ...order(), placedBy: staffIds[1], staffId: staffIds[1] };
    const both = await Promise.all([submit(branchId, sessionId, same), submit(branchId, sessionId, same)]);
    expect(both.map((r) => [r.ok, r.seq])).toEqual([[true, 2], [true, 2]]);
    expect(await submit(branchId, sessionId, same)).toMatchObject({ ok: true, seq: 2, replayed: true });
    expect((await listOrders(sessionId)).map((b) => b.placedBy)).toEqual([null, staffIds[0]]);
    expect(await loadOrders(branchId)).toMatchObject({ orders: [{ byStaff: false }, { byStaff: true }] });

    // 关台以后：新的一单下不进去，下成过的那单重发仍认得
    const table = await createTable(branchId, { areaId: (await createArea(branchId, { name: { en: "Patio" } })).id, code: "T2", capacityMax: 4 });
    const closing = (await openTable(branchId, { tableId: table.id })).id;
    const first = order();
    expect(await submit(branchId, closing, first)).toMatchObject({ ok: true, seq: 1 });
    await closeSession(branchId, closing);
    expect(await submit(branchId, closing, order())).toEqual({ ok: false, reason: "closed" });
    expect(await submit(branchId, closing, first)).toMatchObject({ ok: true, replayed: true });
  });

  test("served: refused for staff, allowed for the branch manager", async () => {
    await markLineServed(branchId, lineId);
    session.token = tokens.staff;
    expect(await cancel(2)).toMatchObject({ ok: false, error: "needs_manager" });
    session.token = tokens.manager;
    expect(await cancel(2)).toMatchObject({ ok: true, view: { canCancelServed: true } });
    expect(await cancelDishAction(branchId, sessionId, { lineId, quantity: 1, expectedRemaining: 1, reason: "other", requestKey: key() })).toMatchObject({ ok: false, error: "invalid" });
  });
});
