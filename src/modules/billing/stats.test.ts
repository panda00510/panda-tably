import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { windowFor } from "@/lib/stats-window";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试造 / 清门店数据
import { diningTables } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { tableSessions } from "@/modules/qr-ordering/schema"; // eslint-disable-line no-restricted-imports -- 测试造会话（账单外键）
import { createArea, createTable } from "@/modules/branch-tables";
import { bills } from "./schema";
import { getChargeTotalsByBranch, getPaidTotalsBySessions, getRevenueByBranchDay } from "./stats";

// 两家时区不同的门店：新加坡 UTC+8、东京 UTC+9。同一个瞬间在两地可能是不同的「日」。
const suffix = Math.random().toString(36).slice(2, 8);
const branchIds: number[] = [];
let n = 0;

afterAll(async () => {
  if (branchIds.length) {
    await db.delete(bills).where(inArray(bills.branchId, branchIds));
    await db.delete(tableSessions).where(inArray(tableSessions.branchId, branchIds));
    await db.delete(diningTables).where(inArray(diningTables.branchId, branchIds));
    await db.delete(branches).where(inArray(branches.id, branchIds));
  }
  await pool.end();
});

async function newBranch(timezone: string) {
  const [b] = await db.insert(branches).values({ slug: `bst-${suffix}-${branchIds.length}`, name: { en: "Stats test" }, timezone }).returning();
  branchIds.push(b!.id);
  return { id: b!.id, areaId: (await createArea(b!.id, { name: { en: "Hall" } })).id };
}

/** 一桌一张账单；金额按默认堂食规则：SC 10%，GST 9%（含 SC）。 */
async function bill(branch: { id: number; areaId: number }, subtotal: number, paidAt: string | null) {
  const table = await createTable(branch.id, { areaId: branch.areaId, code: `T${n++}`, capacityMax: 4 });
  const [s] = await db.insert(tableSessions).values({ branchId: branch.id, tableId: table.id, status: "cleared", openedAt: new Date("2026-12-01T00:00:00Z"), closedAt: new Date("2026-12-01T01:00:00Z"), clearedAt: new Date("2026-12-01T01:00:00Z") }).returning();
  const sc = Math.round(subtotal * 0.1);
  const gst = Math.round((subtotal + sc) * 0.09);
  const [b] = await db
    .insert(bills)
    .values({
      branchId: branch.id,
      sessionId: s!.id,
      orderType: "dine_in",
      tableCode: table.code,
      status: paidAt ? "paid" : "open",
      lines: [],
      subtotalCents: subtotal,
      charges: [
        { name: "Service Charge", rateBp: 1000, baseCents: subtotal, amountCents: sc },
        { name: "GST", rateBp: 900, baseCents: subtotal + sc, amountCents: gst },
      ],
      totalCents: subtotal + sc + gst,
      paymentMethod: paidAt ? "cash" : null,
      paidAt: paidAt ? new Date(paidAt) : null,
    })
    .returning();
  return { sessionId: s!.id, total: b!.totalCents };
}

let sg: Awaited<ReturnType<typeof newBranch>>;
let tokyo: Awaited<ReturnType<typeof newBranch>>;
let paidSession: { sessionId: number; total: number };
let openSession: { sessionId: number; total: number };

beforeAll(async () => {
  sg = await newBranch("Asia/Singapore");
  tokyo = await newBranch("Asia/Tokyo");
  await bill(sg, 7_000, "2026-12-16T15:59:59Z"); // 新加坡 12-16 23:59:59 → 12-16
  paidSession = await bill(sg, 10_000, "2026-12-16T16:00:00Z"); // 新加坡 12-17 00:00:00 → 12-17（左端含）
  await bill(sg, 2_000, "2026-12-17T15:59:59Z"); // 12-17 23:59:59 → 12-17
  await bill(sg, 9_000, "2026-12-17T16:00:00Z"); // 12-18 00:00:00 → 12-18（右端不含）
  openSession = await bill(sg, 4_000, null); // 未付款的账单不算营业额
  await bill(tokyo, 5_000, "2026-12-16T15:30:00Z"); // 东京 12-17 00:30（同一瞬间在新加坡是 12-16 23:30）
});

const day = (id: number, from: string, to: string, tz: string) => windowFor(id, tz, from, to);

describe("getRevenueByBranchDay", () => {
  test("each branch buckets by its own time zone, and the window is [from, to)", async () => {
    const rows = await getRevenueByBranchDay([day(sg.id, "2026-12-17", "2026-12-17", "Asia/Singapore"), day(tokyo.id, "2026-12-17", "2026-12-17", "Asia/Tokyo")]);
    expect(rows).toEqual([
      { branchId: sg.id, day: "2026-12-17", bills: 2, subtotalCents: 12_000, totalCents: 14_388 }, // 10000 + 2000，含费用
      { branchId: tokyo.id, day: "2026-12-17", bills: 1, subtotalCents: 5_000, totalCents: 5_995 },
    ]);
  });

  test("a multi-day range comes back one row per branch and day; days with no paid bill have no row", async () => {
    const rows = await getRevenueByBranchDay([day(sg.id, "2026-12-15", "2026-12-18", "Asia/Singapore")]);
    expect(rows.map((r) => [r.day, r.bills, r.subtotalCents])).toEqual([
      ["2026-12-16", 1, 7_000],
      ["2026-12-17", 2, 12_000],
      ["2026-12-18", 1, 9_000],
    ]);
  });

  test("the same instants read with the wrong zone land on other days — the zone matters", async () => {
    const wrong = await getRevenueByBranchDay([day(tokyo.id, "2026-12-17", "2026-12-17", "Asia/Singapore")]);
    expect(wrong).toEqual([]); // 东京店的那笔 15:30Z 在新加坡口径是 12-16
  });

  test("only branches in the window list are read; an empty list reads nothing", async () => {
    const rows = await getRevenueByBranchDay([day(tokyo.id, "2026-12-01", "2026-12-31", "Asia/Tokyo")]);
    expect(new Set(rows.map((r) => r.branchId))).toEqual(new Set([tokyo.id]));
    expect(await getRevenueByBranchDay([])).toEqual([]);
  });
});

describe("getChargeTotalsByBranch", () => {
  test("sums each named charge over the paid bills in the window", async () => {
    const rows = await getChargeTotalsByBranch([day(sg.id, "2026-12-17", "2026-12-17", "Asia/Singapore"), day(tokyo.id, "2026-12-17", "2026-12-17", "Asia/Tokyo")]);
    const by = (id: number) => Object.fromEntries(rows.filter((r) => r.branchId === id).map((r) => [r.name, r.amountCents]));
    expect(by(sg.id)).toEqual({ "Service Charge": 1_200, GST: 1_188 }); // 1000 + 200；990 + 198
    expect(by(tokyo.id)).toEqual({ "Service Charge": 500, GST: 495 });
  });
});

test("合计超过 int4（21 亿分）时照样算得出，是数字不是字符串", async () => {
  const big = await newBranch("Asia/Singapore");
  // 账单金额列是 int4，单张放得下，两张加起来放不下。
  const a = await bill(big, 1_200_000_000, "2026-12-17T04:00:00Z");
  const b = await bill(big, 1_200_000_000, "2026-12-17T05:00:00Z");
  const window = [day(big.id, "2026-12-17", "2026-12-17", "Asia/Singapore")];
  expect(await getRevenueByBranchDay(window)).toEqual([{ branchId: big.id, day: "2026-12-17", bills: 2, subtotalCents: 2_400_000_000, totalCents: a.total + b.total }]);
  expect((await getChargeTotalsByBranch(window)).map((r) => r.amountCents)).toEqual([237_600_000, 240_000_000]);
});

describe("getPaidTotalsBySessions", () => {
  test("returns the paid total per session and skips unpaid bills and unknown sessions", async () => {
    const m = await getPaidTotalsBySessions([paidSession.sessionId, openSession.sessionId, 2_000_000_000]);
    expect([...m]).toEqual([[paidSession.sessionId, paidSession.total]]);
    expect((await getPaidTotalsBySessions([])).size).toBe(0);
  });
});
