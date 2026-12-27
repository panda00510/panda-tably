import { eq, inArray, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { db, pool } from "@/lib/db";
import { BOM } from "@/lib/csv";
import { createStaff, type Staff } from "@/modules/auth";
import { staffUsers } from "@/modules/auth/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { login } from "@/modules/auth/service"; // eslint-disable-line no-restricted-imports -- 测试要真实会话
import { cancelDish, closeWithoutPayment, correctPaymentMethod, generateBill, markBillPaid, seedDefaultTaxRules } from "@/modules/billing";
import { billMethodChanges, bills, taxRules, unpaidClosures } from "@/modules/billing/schema"; // eslint-disable-line no-restricted-imports -- 测试查记录、清理数据
import { createArea, createTable } from "@/modules/branch-tables";
import { addToWaitlist, createReservation, getWaitlist, listReservationsOnDate } from "@/modules/reservation";
import { reservations, waitlistEntries } from "@/modules/reservation/schema"; // eslint-disable-line no-restricted-imports -- 测试查营业日、清理数据
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createBranch, replaceWeeklyHours } from "@/modules/branches";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createCategory, createItem, setItemActive, updateItem } from "@/modules/hq-menu";
import { menuCategories, menuItems } from "@/modules/hq-menu/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { addCartLine, closeSession, listOrders, markLineServed, openTable, submitCart } from "@/modules/qr-ordering";
import { tableSessions } from "@/modules/qr-ordering/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据

// 日结（M8.3）：真实的登录会话、service 和数据库，只把 cookie 和跳转换成假的。测试库各文件共享：只建、只删自己的数据。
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
// 只为在看板读到一半时插一笔收款（M23），平时原样调用。
vi.mock("@/modules/billing", async (original) => {
  const m = await original<typeof import("@/modules/billing")>();
  return { ...m, getChargeTotalsByBranch: vi.fn(m.getChargeTotalsByBranch) };
});
const { getChargeTotalsByBranch } = await import("@/modules/billing");
const { loadClosing } = await import("./load");
const { closingCsv, closingRows, CLOSING_LABELS } = await import("./export");
const { getDashboard } = await import("../../../hq/_dashboard/dashboard");
const { resolveRange } = await import("../../../hq/_dashboard/range");

const suffix = Math.random().toString(36).slice(2, 8);
const branchIds: number[] = [];
const staffIds: number[] = [];
let categoryId = 0;
let rice = 0; // $10.00
let tea = 0; // $2.00
let n = 0;
const key = () => `dc-${suffix}-${n++}`;
const at = (iso: string) => new Date(iso);
const sgt = (day: string, time: string) => at(`${day}T${time}+08:00`);

async function account(role: Staff["role"], branchId: number | null) {
  const email = `dc-${n++}-${suffix}@panda.test`;
  const password = `pw-${suffix}-${suffix}`;
  const staff = await createStaff({ email, name: `Name ${role}`, password, role, branchId });
  staffIds.push(staff.id);
  const r = await login(email, password, `test-${suffix}`);
  if (!r.ok) throw new Error(r.reason);
  return { id: staff.id, token: r.token };
}

/** 默认营业到凌晨 2 点的门店，默认税费（堂食：服务费 10%，GST 9% 含服务费）。 */
async function newBranch(closesAt = "02:00", timezone?: string) {
  const b = await createBranch({ slug: `dc-${suffix}-${branchIds.length}`, name: { en: "Closing test", zh: "日结测试" }, timezone });
  branchIds.push(b.id);
  await seedDefaultTaxRules(b.id);
  await replaceWeeklyHours(b.id, [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, opensAt: "18:00", closesAt })));
  const area = await createArea(b.id, { name: { en: "Hall" } });
  return { id: b.id, areaId: area.id };
}
type B = Awaited<ReturnType<typeof newBranch>>;

/** 新开一张桌，点 riceQty 份饭（0 = 不点）。 */
async function table(b: B, riceQty = 1) {
  const t = await createTable(b.id, { areaId: b.areaId, code: `T${n++}`, capacityMax: 4 });
  const s = await openTable(b.id, { tableId: t.id, partySize: 2 });
  if (riceQty === 0) return { sessionId: s.id, code: t.code, lineId: 0 };
  const cart = await addCartLine(s.id, { itemId: rice, quantity: riceQty, clientKey: key() });
  await submitCart(s.id, { expectedVersion: cart.version, idempotencyKey: key() });
  return { sessionId: s.id, code: t.code, lineId: (await listOrders(s.id))[0]!.lines[0]!.id };
}

async function pay(b: B, sessionId: number, method: "cash" | "card" | "other", when: Date) {
  const r = await markBillPaid(b.id, sessionId, { method }, when);
  if (!r.ok) throw new Error(r.reason);
  return r.bill;
}

const cancel = (b: B, t: { sessionId: number; lineId: number }, quantity: number, remaining: number, when: Date, canCancelServed = false) =>
  cancelDish(b.id, t.sessionId, { lineId: t.lineId, quantity, expectedRemaining: remaining, reason: "dish_problem", note: "=1+1", requestKey: key() }, { staffId: null, canCancelServed }, when);

let manager: { id: number; token: string };
let worker: { id: number; token: string };
let outsider: { id: number; token: string };
let admin: { id: number; token: string };
let main: B;
let other: B;

beforeAll(async () => {
  categoryId = (await createCategory({ name: { en: `Closing test ${suffix}` } })).id;
  rice = (await createItem({ categoryId, name: { en: "Rice", zh: "饭" }, priceCents: 1000 })).id;
  tea = (await createItem({ categoryId, name: { en: "Tea" }, priceCents: 200 })).id;
  main = await newBranch();
  other = await newBranch();
  manager = await account("branch_manager", main.id);
  worker = await account("branch_staff", main.id);
  outsider = await account("branch_manager", other.id);
  admin = await account("hq_admin", null);
});

afterAll(async () => {
  const sessions = sql`(select id from table_sessions where branch_id in (${sql.join(branchIds.map((id) => sql`${id}`), sql`, `)}))`;
  await db.delete(reservations).where(inArray(reservations.branchId, branchIds));
  await db.delete(bills).where(inArray(bills.branchId, branchIds)); // 更正记录级联删除
  await db.execute(sql`delete from order_batches where session_id in ${sessions}`);
  await db.delete(tableSessions).where(inArray(tableSessions.branchId, branchIds)); // 核销记录级联删除
  const tables = await db.select({ id: diningTables.id }).from(diningTables).where(inArray(diningTables.branchId, branchIds));
  await db.delete(tableBlocks).where(inArray(tableBlocks.tableId, tables.map((t) => t.id)));
  await db.delete(diningTables).where(inArray(diningTables.branchId, branchIds));
  await db.delete(taxRules).where(inArray(taxRules.branchId, branchIds));
  await db.delete(staffUsers).where(inArray(staffUsers.id, staffIds));
  await db.delete(branches).where(inArray(branches.id, branchIds));
  await db.delete(menuItems).where(inArray(menuItems.id, [rice, tea]));
  await db.delete(menuCategories).where(eq(menuCategories.id, categoryId));
  await pool.end();
});

/** 总部看板上这家店这一天。 */
async function onDashboard(branchId: number, day: string) {
  session.token = admin.token;
  const data = await getDashboard(resolveRange({ range: "custom", from: day, to: day }, day), "en");
  session.token = manager.token;
  return data.branches.find((b) => b.branch.id === branchId)!.metrics;
}

describe("daily closing", () => {
  const DAY = "2026-03-05";

  test("totals by method and charge add up to the cent and match the HQ dashboard; cancellations, write-offs and $0 closures are kept apart", async () => {
    session.token = manager.token;
    const a = await table(main, 1); // $10.00 → 11.99
    await pay(main, a.sessionId, "cash", sgt(DAY, "19:00:00"));
    const b = await table(main, 3); // 退 1 份 → $20.00 → 23.98
    await cancel(main, b, 1, 3, sgt(DAY, "19:10:00"));
    await pay(main, b.sessionId, "card", sgt(DAY, "20:00:00"));
    const served = await table(main, 2); // 出了的菜由经理退 1 份，剩下的经理强制关台
    await markLineServed(main.id, served.lineId);
    await cancel(main, served, 1, 2, sgt(DAY, "20:30:00"), true);
    expect(await closeWithoutPayment(main.id, served.sessionId, { now: sgt(DAY, "21:00:00") })).toBe(false); // 不强制：欠钱关不掉
    await closeWithoutPayment(main.id, served.sessionId, { force: true, closedBy: manager.id, now: sgt(DAY, "21:00:00") });
    await closeWithoutPayment(main.id, served.sessionId, { force: true, closedBy: manager.id, now: sgt(DAY, "21:05:00") }); // 再点一次不会多记
    const allBack = await table(main, 1); // 全退了 → $0
    await cancel(main, allBack, 1, 1, sgt(DAY, "21:10:00"));
    await closeWithoutPayment(main.id, allBack.sessionId, { now: sgt(DAY, "21:11:00") });
    const empty = await table(main, 0); // 没点菜；经理带 force 关也不算核销
    await closeWithoutPayment(main.id, empty.sessionId, { force: true, closedBy: manager.id, now: sgt(DAY, "21:12:00") });

    const c = await loadClosing(main.id, DAY, sgt("2026-03-07", "12:00:00"));
    expect(c.takings).toEqual({
      bills: 2,
      subtotalCents: 3000,
      charges: [
        { name: "Service Charge", amountCents: 300 },
        { name: "GST", amountCents: 297 },
      ],
      totalCents: 3597,
      averageCents: 1799,
      methods: [
        { method: "cash", bills: 1, totalCents: 1199 },
        { method: "card", bills: 1, totalCents: 2398 },
        { method: "other", bills: 0, totalCents: 0 },
      ],
    });
    expect(c.cancelled).toEqual({ quantity: 3, valueCents: 3000, byReason: [{ reason: "dish_problem", quantity: 3, valueCents: 3000 }] });
    expect(c.cancellations.map((x) => [x.tableCode, x.served])).toEqual([[b.code, false], [served.code, true], [allBack.code, false]]);
    expect(c.writeOffs).toMatchObject([{ tableCode: served.code, by: "Name branch_manager", subtotalCents: 1000, totalCents: 1199, backfilled: false, at: sgt(DAY, "21:00:00").getTime() }]);
    expect(c.freeCloses).toBe(2);
    expect(c.open).toEqual([]);

    const m = await onDashboard(main.id, DAY);
    expect([m.revenueCents, m.subtotalCents, m.paidBills, m.charges.map((x) => x.amountCents).sort()]).toEqual([3597, 3000, 2, [297, 300]]);
  });

  test("after midnight belongs to the evening before, until 3 hours after closing (D38), on the closing and on the dashboard", async () => {
    session.token = manager.token;
    const day = "2026-04-09";
    const late = await table(main);
    await pay(main, late.sessionId, "cash", sgt("2026-04-10", "04:59:59")); // 02:00 打烊
    const next = await table(main);
    await pay(main, next.sessionId, "card", sgt("2026-04-10", "05:00:00"));
    const now = sgt("2026-04-20", "12:00:00");
    expect((await loadClosing(main.id, day, now)).bills.map((x) => x.tableCode)).toEqual([late.code]);
    expect((await loadClosing(main.id, "2026-04-10", now)).bills.map((x) => x.tableCode)).toEqual([next.code]);
    expect((await onDashboard(main.id, day)).revenueCents).toBe(1199);
    expect((await onDashboard(main.id, "2026-04-10")).revenueCents).toBe(1199);
    // 凌晨 1 点时「今天」还是前一天；乱写和将来的日期看今天
    for (const bad of [undefined, "nope", "2026-13-40", "2026-05-01", ["a"]])
      expect((await loadClosing(main.id, bad, sgt("2026-04-10", "01:00:00"))).date).toBe(day);
  });

  test.each([
    { closesAt: "01:00", day: "2026-05-05", paidDay: "2026-05-06", paidTime: "01:10:00" },
    { closesAt: "23:30", day: "2026-05-12", paidDay: "2026-05-13", paidTime: "00:05:00" },
  ])("closing $closesAt, paid $paidTime: counts for the evening before, on the closing and the dashboard, and can still be corrected", async ({ closesAt, day, paidDay, paidTime }) => {
    const b = await newBranch(closesAt);
    const boss = await account("branch_manager", b.id);
    session.token = boss.token;
    const paidAt = sgt(paidDay, paidTime);
    const t = await table(b);
    const bill = await pay(b, t.sessionId, "cash", paidAt);
    const c = await loadClosing(b.id, undefined, paidAt);
    expect([c.date, c.takings.totalCents]).toEqual([day, 1199]);
    expect(await correctPaymentMethod(b.id, bill.id, { from: "cash", to: "card", requestKey: key() }, boss.id, paidAt)).toEqual({ ok: true, replayed: false });
    session.token = admin.token;
    const m = await getDashboard(resolveRange({ range: "custom", from: day, to: paidDay }, paidDay), "en");
    session.token = boss.token;
    expect(m.branchDaily.find((x) => x.branchId === b.id)!.points.map((d) => [d.day, d.revenueCents])).toEqual([[day, 1199], [paidDay, 0]]);
  });

  test("open tables are listed, with the amount including charges, only on the current business day", async () => {
    session.token = manager.token;
    const b = await newBranch();
    const boss = await account("branch_manager", b.id);
    session.token = boss.token;
    const t = await table(b, 2);
    await table(b, 0); // 没点菜的桌不欠钱
    await generateBill(b.id, t.sessionId);
    const today = await loadClosing(b.id, undefined);
    expect(today.open).toEqual([{ tableCode: t.code, subtotalCents: 2000, totalCents: 2398 }]);
    expect(today.takings.bills).toBe(0);
    expect((await loadClosing(b.id, "2026-03-05")).open).toEqual([]);
  });

  test("a bill paid after its table was written off counts as takings, not as written off; no tax rules → amount not recorded", async () => {
    const b = await newBranch();
    session.token = (await account("branch_manager", b.id)).token;
    const now = sgt("2026-06-02", "12:00:00");
    const later = await table(b);
    await closeWithoutPayment(b.id, later.sessionId, { force: true, now: sgt("2026-06-01", "20:00:00") });
    expect((await loadClosing(b.id, "2026-06-01", now)).writeOffs).toHaveLength(1);
    await pay(b, later.sessionId, "cash", sgt("2026-06-01", "20:05:00"));
    const c = await loadClosing(b.id, "2026-06-01", now);
    expect([c.writeOffs.length, c.takings.totalCents, c.freeCloses]).toEqual([0, 1199, 0]);

    const bare = await table(b);
    await db.delete(taxRules).where(eq(taxRules.branchId, b.id));
    await closeWithoutPayment(b.id, bare.sessionId, { force: true, now: sgt("2026-06-01", "21:00:00") });
    expect((await loadClosing(b.id, "2026-06-01", now)).writeOffs).toMatchObject([{ subtotalCents: 1000, totalCents: null, by: null }]);
  });

  test("only managers of this branch and HQ can load it", async () => {
    session.token = worker.token;
    await expect(loadClosing(main.id, undefined)).rejects.toThrow("NEXT_FORBIDDEN");
    session.token = outsider.token;
    await expect(loadClosing(main.id, undefined)).rejects.toThrow("NEXT_FORBIDDEN");
    session.token = admin.token;
    await expect(loadClosing(main.id, undefined)).resolves.toMatchObject({ branch: { id: main.id } });
  });

  test("CSV carries the same figures, the corrections and the cancellations, and neutralises formulas in staff notes", async () => {
    session.token = manager.token;
    const day = "2026-07-07";
    const t = await table(main, 2);
    await cancel(main, t, 1, 2, sgt(day, "19:00:00"));
    const bill = await pay(main, t.sessionId, "cash", sgt(day, "19:30:00"));
    await correctPaymentMethod(main.id, bill.id, { from: "cash", to: "card", requestKey: key() }, manager.id, sgt(day, "19:40:00"));
    const data = await loadClosing(main.id, day, sgt("2026-07-09", "12:00:00"));
    const labels = {
      ...(Object.fromEntries(CLOSING_LABELS.map((k) => [k, k])) as Record<(typeof CLOSING_LABELS)[number], string>),
      methods: { cash: "Cash", card: "Card", other: "Other" },
      reasons: { changed_mind: "a", wrong_order: "b", sold_out: "c", dish_problem: "Problem", other: "e" },
    };
    const csv = closingCsv(data, labels, "zh");
    expect(csv.startsWith(BOM)).toBe(true);
    const lines = csv.slice(1).split("\r\n");
    expect(lines).toEqual(
      expect.arrayContaining([
        "branch,日结测试",
        "status,complete",
        "Card,1,11.99",
        "Cash,0,0",
        "total,11.99",
        `${day} 19:30,${t.code},Card,Cash,10,1.99,11.99`,
        `${day} 19:40,${t.code},Cash,Card,Name branch_manager`,
        `${day} 19:00,${t.code},饭,1,10,Problem,'=1+1,no,`,
      ]),
    );
  });
});

describe("日结读到一半有人收款（M22）", () => {
  test("这笔钱只算一次，不会已收和未结两边都没有", async () => {
    const b = await newBranch();
    const t = await table(b);
    const bill = await generateBill(b.id, t.sessionId);
    session.token = (await account("branch_manager", b.id)).token;
    // 拿住 table_sessions：日结读完已付账单后会停在读桌台会话上，这时提交一笔收款。
    const blocker = await pool.connect();
    try {
      await blocker.query("begin");
      await blocker.query("lock table table_sessions in access exclusive mode");
      const { pid } = (await blocker.query("select pg_backend_pid() as pid")).rows[0];
      const reading = loadClosing(b.id, undefined);
      await expect.poll(async () => (await pool.query("select 1 from pg_stat_activity where $1 = any(pg_blocking_pids(pid))", [pid])).rowCount).toBeGreaterThan(0);
      await new Promise((r) => setTimeout(r, 200)); // 不挡着的那几个查询先读完
      await blocker.query("update bills set status = 'paid', payment_method = 'cash', paid_at = now() where id = $1", [bill.id]);
      await blocker.query("update table_sessions set status = 'closed', closed_at = now() where id = $1", [t.sessionId]);
      await blocker.query("commit");
      const c = await reading;
      expect(c.takings.totalCents + c.open.reduce((sum, o) => sum + (o.totalCents ?? 0), 0)).toBe(bill.totalCents);
    } finally {
      await blocker.query("rollback").catch(() => {});
      blocker.release();
    }
  });
});

describe("总部看板读到一半有人收款（M23）", () => {
  test("营业额和费用分项是同一时刻的数", async () => {
    const day = "2026-04-08";
    const b = await newBranch();
    const first = await table(b);
    await pay(b, first.sessionId, "cash", sgt(day, "20:00:00"));
    const second = await table(b);
    const bill = await generateBill(b.id, second.sessionId);
    session.token = admin.token;
    const real = vi.mocked(getChargeTotalsByBranch).getMockImplementation()!;
    const client = await pool.connect(); // 看板的事务里不能再向连接池要连接，先借好
    try {
      vi.mocked(getChargeTotalsByBranch).mockImplementationOnce(async (...args) => {
        await new Promise((r) => setTimeout(r, 300)); // 营业额那条查询先跑完
        await client.query("update bills set status = 'paid', payment_method = 'cash', paid_at = $2 where id = $1", [bill.id, sgt(day, "20:30:00")]);
        return real(...args);
      });
      const data = await getDashboard(resolveRange({ range: "custom", from: day, to: day }, day), "en");
      const m = data.branches.find((x) => x.branch.id === b.id)!.metrics;
      expect(m.charges.reduce((sum, c) => sum + c.amountCents, 0)).toBe(m.revenueCents - m.subtotalCents);
    } finally {
      client.release();
    }
  });
});

describe("payment method correction (D37)", () => {
  const DAY = "2026-08-11";
  const NOW = sgt(DAY, "22:00:00");
  async function paidBill(method: "cash" | "card" = "cash", when = sgt(DAY, "20:00:00")) {
    const t = await table(main);
    return pay(main, t.sessionId, method, when);
  }
  const fix = (billId: number, from: "cash" | "card" | "other", to: "cash" | "card" | "other", requestKey = key(), now = NOW, branch = main.id) =>
    correctPaymentMethod(branch, billId, { from, to, requestKey }, manager.id, now);
  const row = async (billId: number) => (await db.select().from(bills).where(eq(bills.id, billId)))[0]!;
  const steps = async (billId: number) =>
    (await db.select().from(billMethodChanges).where(eq(billMethodChanges.billId, billId)).orderBy(billMethodChanges.id)).map((c) => `${c.fromMethod}>${c.toMethod}`);

  test("changes only the method, keeps every step, and a retry records one step", async () => {
    const bill = await paidBill();
    const k = key();
    expect(await fix(bill.id, "cash", "card", k)).toEqual({ ok: true, replayed: false });
    expect(await fix(bill.id, "cash", "card", k)).toEqual({ ok: true, replayed: true });
    expect(await fix(bill.id, "card", "cash")).toMatchObject({ ok: true });
    expect(await fix(bill.id, "cash", "other")).toMatchObject({ ok: true });
    expect(await steps(bill.id)).toEqual(["cash>card", "card>cash", "cash>other"]);
    const after = await row(bill.id);
    expect(after).toMatchObject({ paymentMethod: "other", totalCents: bill.totalCents, subtotalCents: bill.subtotalCents, paidAt: bill.paidAt, paidBy: bill.paidBy, charges: bill.charges });
    session.token = manager.token;
    const c = await loadClosing(main.id, DAY, NOW);
    const listed = c.bills.find((x) => x.id === bill.id)!;
    expect([listed.method, listed.changes.map((s) => [s.from, s.to, s.by])]).toEqual([
      "other",
      [["cash", "card", "Name branch_manager"], ["card", "cash", "Name branch_manager"], ["cash", "other", "Name branch_manager"]],
    ]);
  });

  test("refuses stale, same, past-day, other-branch, unpaid and malformed requests without writing", async () => {
    const bill = await paidBill();
    expect(await fix(bill.id, "card", "other")).toEqual({ ok: false, reason: "changed" });
    expect(await fix(bill.id, "cash", "cash")).toEqual({ ok: false, reason: "invalid" });
    expect(await fix(bill.id, "cash", "card", "x y")).toEqual({ ok: false, reason: "invalid" });
    expect(await fix(bill.id, "cash", "card", key(), sgt("2026-08-12", "05:00:00"))).toEqual({ ok: false, reason: "not_today" });
    expect(await fix(bill.id, "cash", "card", key(), NOW, other.id)).toEqual({ ok: false, reason: "not_found" });
    const open = await table(main);
    expect(await fix((await generateBill(main.id, open.sessionId)).id, "cash", "card")).toEqual({ ok: false, reason: "not_found" });
    expect(await fix(2_000_000_000, "cash", "card")).toEqual({ ok: false, reason: "not_found" });
    expect(await steps(bill.id)).toEqual([]);
    expect((await row(bill.id)).paymentMethod).toBe("cash");
    // 打烊后 3 小时内还是同一个营业日（D38）
    expect(await fix(bill.id, "cash", "card", key(), sgt("2026-08-12", "04:59:00"))).toMatchObject({ ok: true });
  });

  test("concurrent different changes: one wins; concurrent retries of one change: one step", async () => {
    const a = await paidBill();
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => fix(a.id, "cash", i % 2 ? "card" : "other")));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok && r.reason === "changed")).toHaveLength(7);
    expect(await steps(a.id)).toHaveLength(1);

    const b = await paidBill();
    const k = key();
    const retries = await Promise.all(Array.from({ length: 8 }, () => fix(b.id, "cash", "card", k)));
    expect(retries.every((r) => r.ok)).toBe(true);
    expect(await steps(b.id)).toEqual(["cash>card"]);
    expect(await db.select().from(unpaidClosures).where(eq(unpaidClosures.branchId, other.id))).toEqual([]);
  });
});

describe("dish sales on the HQ dashboard", () => {
  test("options and renames stay one row, archived dishes still count; cancelled, unpaid and written-off dishes don't", async () => {
    const groups = [{ id: "size", name: { en: "Size" }, minSelect: 1, maxSelect: 1, options: [{ id: "s", name: { en: "Small" }, priceDeltaCents: 0 }, { id: "l", name: { en: "Large" }, priceDeltaCents: 300 }] }];
    const soup = (await createItem({ categoryId, name: { en: "Soup", zh: "汤" }, priceCents: 500, optionGroups: groups })).id;
    const b = await newBranch();
    const day = "2026-09-09";
    const order = async (size: "s" | "l", quantity: number) => {
      const t = await table(b, 0);
      const cart = await addCartLine(t.sessionId, { itemId: soup, options: { size: [size] }, quantity, clientKey: key() });
      await submitCart(t.sessionId, { expectedVersion: cart.version, idempotencyKey: key() });
      return { sessionId: t.sessionId, lineId: (await listOrders(t.sessionId))[0]!.lines[0]!.id };
    };
    const small = await order("s", 2);
    await pay(b, small.sessionId, "cash", sgt(day, "19:00:00"));
    await updateItem(soup, { categoryId, name: { en: "Pork soup", zh: "猪肉汤" }, priceCents: 500, optionGroups: groups });
    const large = await order("l", 3);
    await cancel(b, large, 1, 3, sgt(day, "19:30:00"));
    await pay(b, large.sessionId, "card", sgt(day, "20:00:00"));
    await order("s", 4); // 还没付
    await closeWithoutPayment(b.id, (await order("s", 5)).sessionId, { force: true, now: sgt(day, "21:00:00") });
    await setItemActive(soup, false);

    session.token = admin.token;
    const data = await getDashboard(resolveRange({ range: "custom", from: day, to: day }, day), "zh");
    // 2 份小份 × 5.00 + 2 份大份 × 8.00；看板是全部门店的，别的测试同一天没有账单
    expect(data.dishes.filter((d) => d.itemId === soup)).toEqual([{ itemId: soup, name: "猪肉汤", quantity: 4, revenueCents: 2600 }]);
    const { exportRows } = await import("../../../hq/_dashboard/export");
    const labels = new Proxy({}, { get: (_, k) => String(k) }) as Parameters<typeof exportRows>[2];
    expect(exportRows("dishes", data, labels)).toEqual(expect.arrayContaining([["dish", "quantity", "dishRevenue"], ["猪肉汤", 4, 26]]));
    await db.delete(menuItems).where(eq(menuItems.id, soup));
  });
});

describe("random reconciliation", () => {
  test("price changes, partial cancels, write-offs, late payments and method corrections: bills, closing, CSV, dashboard and dish sales agree to the cent", async () => {
    session.token = manager.token;
    let seed = Number(process.env.SEED ?? 11);
    const rnd = (max: number) => ((seed = (seed * 48271) % 2147483647), seed % max);
    const METHODS = ["cash", "card", "other"] as const;
    const dishIds: number[] = [];
    const price = () => 1 + rnd(3000);
    for (let i = 0; i < 3; i++) dishIds.push((await createItem({ categoryId, name: { en: `R${i}` }, priceCents: price() })).id);
    const b = await newBranch();
    const day = "2027-07-14";
    let minute = 0;
    const when = () => new Date(sgt(day, "18:00:00").getTime() + 60_000 * ++minute);
    const want = { bills: 0, subtotal: 0, total: 0, cancelled: 0, writeOffs: 0, methods: { cash: 0, card: 0, other: 0 } };

    for (let round = 0; round < 25; round++) {
      const t = await table(b, 0);
      let lineCount = 0;
      for (let batch = rnd(2); batch >= 0; batch--) {
        let version = 0;
        for (let l = rnd(3); l >= 0; l--, lineCount++) version = (await addCartLine(t.sessionId, { itemId: dishIds[rnd(3)]!, quantity: 1 + rnd(4), clientKey: key() })).version;
        await submitCart(t.sessionId, { expectedVersion: version, idempotencyKey: key() });
        const id = dishIds[rnd(3)]!; // 下单之后总部改价：已下的单不变
        await updateItem(id, { categoryId, name: { en: "R" }, priceCents: price() });
      }
      if (rnd(2)) await generateBill(b.id, t.sessionId);
      const lines = (await listOrders(t.sessionId)).flatMap((o) => o.lines);
      let due = 0;
      for (const line of lines) {
        let left = line.quantity;
        while (left > 0 && rnd(3) === 0) {
          const q = 1 + rnd(left);
          await cancel(b, { sessionId: t.sessionId, lineId: line.id }, q, left, when());
          left -= q;
          want.cancelled += q * line.unitPriceCents;
        }
        due += left * line.unitPriceCents;
      }
      expect(lines).toHaveLength(lineCount);
      const outcome = rnd(4); // 0、1 付款；2 经理免单关台；3 免单后又收了款
      if (outcome >= 2 || due === 0) await closeWithoutPayment(b.id, t.sessionId, { force: true, closedBy: manager.id, now: when() });
      if (due === 0) continue;
      if (outcome === 2) {
        want.writeOffs += due;
        continue;
      }
      let method: (typeof METHODS)[number] = METHODS[rnd(3)]!;
      const bill = await pay(b, t.sessionId, method, when());
      expect(bill.subtotalCents).toBe(due);
      expect(bill.lines.reduce((n, l) => n + l.lineTotalCents, 0)).toBe(due);
      while (rnd(3) === 0) {
        const to = METHODS[(METHODS.indexOf(method) + 1 + rnd(2)) % 3]!;
        expect(await correctPaymentMethod(b.id, bill.id, { from: method, to, requestKey: key() }, manager.id, when())).toEqual({ ok: true, replayed: false });
        method = to;
      }
      want.bills++;
      want.subtotal += due;
      want.total += bill.totalCents;
      want.methods[method] += bill.totalCents;
    }
    expect(minute).toBeLessThan(600); // 都在同一个营业日里

    session.token = admin.token; // b 是新店，main 的经理看不了
    const data = await loadClosing(b.id, day, sgt("2027-07-20", "12:00:00"));
    const { takings } = data;
    expect([takings.bills, takings.subtotalCents, takings.totalCents]).toEqual([want.bills, want.subtotal, want.total]);
    expect(Object.fromEntries(takings.methods.map((m) => [m.method, m.totalCents]))).toEqual(want.methods);
    expect(data.cancelled.valueCents).toBe(want.cancelled);
    expect(data.writeOffs.reduce((n, w) => n + w.subtotalCents, 0)).toBe(want.writeOffs);

    // CSV：账单逐行相加、付款方式相加、费用相加都回到合计
    const cents = (v: unknown) => Math.round(Number(v) * 100);
    const labels = { ...(Object.fromEntries(CLOSING_LABELS.map((k) => [k, k])) as Record<(typeof CLOSING_LABELS)[number], string>), methods: { cash: "cash", card: "card", other: "other" }, reasons: { changed_mind: "a", wrong_order: "b", sold_out: "c", dish_problem: "d", other: "e" } } as Parameters<typeof closingRows>[1];
    const rows = closingRows(data, labels, "en");
    const section = (first: string) => rows.slice(rows.findIndex((r) => r[0] === first) + 1, rows.indexOf(rows.slice(rows.findIndex((r) => r[0] === first)).find((r) => r.length === 0)!));
    const billRows = section("time");
    expect(billRows).toHaveLength(want.bills);
    expect(billRows.reduce((n, r) => n + cents(r[6]), 0)).toBe(want.total);
    expect(billRows.reduce((n, r) => n + cents(r[4]) + cents(r[5]), 0)).toBe(want.total);
    expect(section("method").reduce((n, r) => n + cents(r[2]), 0)).toBe(want.total);

    const dash = await getDashboard(resolveRange({ range: "custom", from: day, to: day }, day), "en");
    const m = dash.branches.find((x) => x.branch.id === b.id)!.metrics;
    expect([m.paidBills, m.subtotalCents, m.revenueCents]).toEqual([want.bills, want.subtotal, want.total]);
    expect(Object.fromEntries(m.charges.map((c) => [c.name, c.amountCents]))).toEqual(Object.fromEntries(takings.charges.map((c) => [c.name, c.amountCents])));
    expect(dash.dishes.filter((d) => dishIds.includes(d.itemId)).reduce((n, d) => n + d.revenueCents, 0)).toBe(want.subtotal);
    await db.delete(menuItems).where(inArray(menuItems.id, dishIds));
  });
});

// 换日点前后两分钟。门店（洛杉矶）、服务器进程（UTC+14）、总部默认（新加坡）三个时区互不相同。
// 营业 18:00–02:00：营业日 D 到次日 05:00（打烊后 3 小时）为止。
describe("换日前后几分钟，每件事算进哪一天", () => {
  const D = "2027-06-10";
  const E = "2027-06-11";
  const la = (day: string, time: string) => at(`${day}T${time}:00-07:00`); // 6 月是夏令时
  const LAST = la(E, "04:58"); // 还算 D
  const FIRST = la(E, "05:02"); // 已经是 E
  const serverZone = process.env.TZ;
  let b: B;

  /** 在 when 这一刻开台；riceQty > 0 时点菜。 */
  async function seatedAt(when: Date, riceQty: number) {
    const t = await createTable(b.id, { areaId: b.areaId, code: `T${n++}`, capacityMax: 4 });
    const s = await openTable(b.id, { tableId: t.id, partySize: 2 }, when);
    if (riceQty === 0) return { sessionId: s.id, lineId: 0 };
    const cart = await addCartLine(s.id, { itemId: rice, quantity: riceQty, clientKey: key() });
    await submitCart(s.id, { expectedVersion: cart.version, idempotencyKey: key() });
    return { sessionId: s.id, lineId: (await listOrders(s.id))[0]!.lines[0]!.id };
  }

  beforeAll(async () => {
    process.env.TZ = "Pacific/Kiritimati";
    b = await newBranch("02:00", "America/Los_Angeles");
    await createTable(b.id, { areaId: b.areaId, code: "BOOK", capacityMax: 4 });
    // 订座：次日 00:30 仍是 D 的营业时段；次日 18:00 开门是 E。
    for (const [startAt, phone] of [[la(E, "00:30"), "+6583120001"], [la(E, "18:00"), "+6583120002"]] as const) {
      const made = await createReservation({ branchId: b.id, startAt, partySize: 2, guestName: "Edge", phone, locale: "en", idempotencyKey: key() }, { now: la(D, "12:00") });
      if (!made.ok) throw new Error(made.reason);
    }
    for (const when of [LAST, FIRST]) {
      await pay(b, (await seatedAt(when, 1)).sessionId, "cash", when); // 开台、点单、收款
      const written = await seatedAt(when, 2);
      await cancel(b, written, 1, 2, when); // 退一份
      await closeWithoutPayment(b.id, written.sessionId, { force: true, now: when }); // 另一份免单关台
      await closeSession(b.id, (await seatedAt(when, 0)).sessionId, when); // 没点菜直接关台
      await addToWaitlist(b.id, { name: "Edge", partySize: 2, phone: "", note: "", key: key() }, { now: when });
    }
  }, 60_000);
  afterAll(() => {
    if (serverZone === undefined) delete process.env.TZ;
    else process.env.TZ = serverZone;
  });

  test.each([
    [D, LAST, "00:30"],
    [E, FIRST, "18:00"],
  ])("%s：日结和看板只含这一天的事，数字一致", async (day, when, booked) => {
    session.token = admin.token;
    const closing = await loadClosing(b.id, day, la("2027-06-13", "12:00"));
    expect(closing.bills.map((x) => x.paidAt)).toEqual([when.getTime()]);
    expect(closing.cancellations.map((x) => x.at)).toEqual([when.getTime()]);
    expect(closing.writeOffs.map((x) => x.at)).toEqual([when.getTime()]);
    expect(closing.freeCloses).toBe(1);

    const dashboard = await onDashboard(b.id, day);
    expect(dashboard).toMatchObject({ paidBills: 1, revenueCents: closing.takings.totalCents, sessions: 3, covers: 6, bookings: 1 });

    const list = await listReservationsOnDate(b.id, day);
    expect(list.map((r) => new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "America/Los_Angeles" }).format(r.startAt))).toEqual([booked]);
  });

  test("候位记在登记那一刻的营业日，换日后名单里只剩新一天的", async () => {
    const rows = await db.select({ day: waitlistEntries.businessDate }).from(waitlistEntries).where(eq(waitlistEntries.branchId, b.id)).orderBy(waitlistEntries.createdAt);
    expect(rows.map((r) => r.day)).toEqual([D, E]);
    expect((await getWaitlist(b.id, LAST)).entries).toHaveLength(1);
    expect((await getWaitlist(b.id, FIRST)).entries).toHaveLength(1);
  });
});
