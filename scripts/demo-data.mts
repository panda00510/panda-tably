// 演示数据本体，只由 scripts/demo.mts（指向 panda_tably_demo 之后）和 e2e 数据准备（指向 e2e 库之后）导入。所有时间都相对「现在」，任何时候跑都是一个热闹的晚上。
// 尽量走各模块的 service（和页面同一套规则）；只有「下单时间」要倒回去，service 没有这个参数，直接改库。
// 人名和手机号一眼就能看出是假的。
import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { db } from "@/lib/db";
import { zonedParts } from "@/lib/time";
import { createStaff } from "@/modules/auth";
import { generateBill, markBillPaid, seedTaxRules, type PaymentMethod } from "@/modules/billing";
import { createArea, createTable, moveTable, seedTables } from "@/modules/branch-tables";
import { getActiveBranchBySlug, markSetup, replaceWeeklyHours, seedBranches } from "@/modules/branches";
import { getBranchMenu, seedMenu } from "@/modules/hq-menu";
import { addCartLine, clearSession, closeSession, getCart, markBatchServed, markLineServed, openTable, submitCart } from "@/modules/qr-ordering";
import {
  changeReservationTable,
  completeReservationForSession,
  createReservationByStaff,
  DEFAULT_BOOKING_RULES,
  seatReservation,
  updateBookingRules,
} from "@/modules/reservation";

const MINUTE = 60_000;
const SLOT = 15;
const NOW = new Date();
/** minutes 分钟之后（负数 = 之前）。 */
const at = (minutes: number) => new Date(NOW.getTime() + minutes * MINUTE);
/** 之后第一个订座时间格（15 分钟一格）。 */
const slot = (minutes: number) => new Date(Math.ceil(at(minutes).getTime() / (SLOT * MINUTE)) * SLOT * MINUTE);

let serial = 0;
const key = () => `demo-${Date.now().toString(36)}-${serial++}`;
const must = <T,>(value: T | null | undefined, what: string): T => {
  if (value === null || value === undefined) throw new Error(`demo: ${what}`);
  return value;
};

type Dish = { itemId: number; options: Record<string, string[]> };
const menus = new Map<number, Dish[]>();
async function menuOf(branchId: number): Promise<Dish[]> {
  let dishes = menus.get(branchId);
  if (!dishes) {
    dishes = (await getBranchMenu(branchId, { forGuests: true })).flatMap((c) =>
      c.items
        .filter((i) => !i.soldOut)
        .map((i) => ({
          itemId: i.id,
          options: Object.fromEntries(i.optionGroups.filter((g) => g.minSelect > 0).map((g) => [g.id, g.options.slice(0, g.minSelect).map((o) => o.id)])),
        })),
    );
    menus.set(branchId, dishes);
  }
  return dishes;
}

/** 这桌下一单：count 道菜，下单时间是 minutesAgo 分钟前。返回批次 id。 */
async function order(branchId: number, sessionId: number, count: number, minutesAgo: number, note?: string): Promise<number> {
  const dishes = await menuOf(branchId);
  for (let i = 0; i < count; i++) {
    const dish = dishes[(serial * 7 + i * 5) % dishes.length]!;
    await addCartLine(sessionId, { ...dish, quantity: 1 + ((i + serial) % 3 === 0 ? 1 : 0), note: i === 0 ? (note ?? null) : null, clientKey: key() });
  }
  const cart = await getCart(sessionId);
  const sent = await submitCart(sessionId, { expectedVersion: cart.version, idempotencyKey: key() });
  if (!sent.ok) throw new Error(`demo: 下单失败 ${sent.reason}`);
  await db.execute(sql`UPDATE order_batches SET created_at = ${at(-minutesAgo).toISOString()} WHERE id = ${sent.batchId}`);
  return sent.batchId;
}

const lineIds = async (batchId: number) =>
  (await db.execute<{ id: number }>(sql`SELECT id FROM order_lines WHERE batch_id = ${batchId} ORDER BY id`)).rows.map((r) => r.id);

async function pay(branchId: number, sessionId: number, when: Date, paidBy: number) {
  const bill = await generateBill(branchId, sessionId);
  const method: PaymentMethod = (["cash", "card", "other"] as const)[sessionId % 3]!;
  const paid = await markBillPaid(branchId, sessionId, { method, expectedTotalCents: bill.totalCents, paidBy }, when);
  if (!paid.ok) throw new Error("demo: 结账失败");
}

/** 大堂 16 张、户外 8 张、包间 6 张，平面图上摆好。返回 桌号 → 桌台 id。 */
async function layout(branchId: number): Promise<Map<string, number>> {
  const areas = [
    { name: { en: "Main hall", zh: "大厅" }, prefix: "A", perRow: 6, seats: [2, 2, 4, 4, 4, 4, 2, 2, 4, 4, 6, 6, 4, 4, 2, 8] },
    { name: { en: "Patio", zh: "户外" }, prefix: "B", perRow: 4, seats: [2, 2, 4, 4, 2, 2, 4, 6] },
    { name: { en: "Private rooms", zh: "包间" }, prefix: "P", perRow: 3, seats: [8, 8, 10, 10, 12, 12] },
  ];
  const ids = new Map<string, number>();
  for (const area of areas) {
    const { id: areaId } = await createArea(branchId, { name: area.name });
    for (const [i, capacityMax] of area.seats.entries()) {
      const code = `${area.prefix}${i + 1}`;
      const table = await createTable(branchId, { areaId, code, capacityMax });
      await moveTable(branchId, table.id, { x: (i % area.perRow) * 3, y: Math.floor(i / area.perRow) * 3 });
      ids.set(code, table.id);
    }
  }
  return ids;
}

const GUESTS = ["演示·王先生", "Demo Tan", "演示·林女士", "Demo Priya", "演示·陈小姐", "Demo Kumar", "演示·黄先生", "Demo Alice", "演示·李太太", "Demo Farid"];
const guest = (i: number) => ({ guestName: GUESTS[i % GUESTS.length]!, phone: `8000${String((i % GUESTS.length) + 1).padStart(4, "0")}`, locale: i % 2 ? "en" : "zh" });

/** 订一张指定的桌（员工代订，再换到那张桌上）。 */
async function book(branchId: number, tableId: number, startAt: Date, partySize: number, i: number, note: string | null = null, now = NOW) {
  const r = await createReservationByStaff({ branchId, startAt, partySize, ...guest(i), idempotencyKey: key(), note }, { now });
  if (!r.ok) throw new Error(`demo: 订座失败 ${r.reason}`);
  if (r.tableId !== tableId) {
    const moved = await changeReservationTable(branchId, r.reservation.id, tableId);
    if (!moved.ok) throw new Error(`demo: 换桌失败 ${moved.reason}`);
  }
  return r.reservation.id;
}

/** 过去 14 天：散客和订座都有，全部结账清台，给会员记录和总部看板用。 */
async function history(branchId: number, tables: number[], perDay: number, paidBy: number, bookings: boolean) {
  for (let day = 14; day >= 1; day--) {
    const base = -day * 24 * 60;
    for (let i = 0; i < perDay + (day % 3); i++) {
      const opened = at(base + (i % 4) * 10);
      const session = await openTable(branchId, { tableId: tables[i % tables.length]!, partySize: 1 + ((i + day) % 4) }, opened);
      const batch = await order(branchId, session.id, 2 + ((i + day) % 3), -base - (i % 4) * 10 - 5);
      await markBatchServed(branchId, batch, new Date(opened.getTime() + 20 * MINUTE));
      await pay(branchId, session.id, new Date(opened.getTime() + 55 * MINUTE), paidBy);
      await clearSession(branchId, session.id, new Date(opened.getTime() + 60 * MINUTE));
    }
    if (!bookings) continue;
    for (let i = 0; i < 2; i++) {
      const start = slot(base + i * 15);
      const created = new Date(start.getTime() - 60 * MINUTE);
      const id = await book(branchId, tables[tables.length - 1 - i]!, start, 2, day * 2 + i, null, created);
      const seated = await seatReservation(branchId, id, { now: start });
      if (!seated.ok) throw new Error(`demo: 入座失败 ${seated.reason}`);
      const sessionId = seated.reservation.sessionId!;
      const batch = await order(branchId, sessionId, 3, -base - i * 15 - 5);
      await markBatchServed(branchId, batch, new Date(start.getTime() + 25 * MINUTE));
      await pay(branchId, sessionId, new Date(start.getTime() + 70 * MINUTE), paidBy);
      await completeReservationForSession(branchId, sessionId);
      await clearSession(branchId, sessionId, new Date(start.getTime() + 75 * MINUTE));
    }
  }
}

/**
 * 往当前 DATABASE_URL 指向的库里造现场。默认装修 chinatown（现场）和 tanjong-pagar（只有历史）；
 * e2e 传自己建的门店和密码。连接池由调用方关。
 */
export async function seedDemo({ slug = "chinatown", otherSlug = "tanjong-pagar" as string | null, password = randomBytes(12).toString("base64url") } = {}) {
  await migrate(db, { migrationsFolder: "./drizzle" });
  await seedBranches();
  const branch = must(await getActiveBranchBySlug(slug), `没有 ${slug} 门店`);
  const other = otherSlug ? must(await getActiveBranchBySlug(otherSlug), `没有 ${otherSlug} 门店`) : null;
  const tables = await layout(branch.id);
  await seedTables(); // 另一家店用默认的几张桌（chinatown 已经有区域，不会重复建）
  await seedTaxRules();
  await seedMenu();

  // 营业时间要盖住「现在」前后：白天用正常的 11:00–23:59；其他时间跑的话，从 8 小时前开到第二天。
  const { minutes } = zonedParts(NOW, branch.timezone);
  const hour = Math.floor(minutes / 60);
  const pad = (h: number) => String((h + 24) % 24).padStart(2, "0");
  const [opensAt, closesAt] = hour >= 11 && hour <= 18 ? ["11:00", "23:59"] : [`${pad(hour - 8)}:00`, `${pad(hour - 9)}:59`];
  for (const b of other ? [branch, other] : [branch]) {
    await replaceWeeklyHours(b.id, [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, opensAt, closesAt })));
    await updateBookingRules(b.id, { ...DEFAULT_BOOKING_RULES, slotMinutes: SLOT, maxParty: 12 });
    // 演示的是开业已久的店：开店清单里只能靠记录的几项也算做过了，清单横幅收起（第二家店没建员工账号）。
    for (const mark of ["rulesReviewedAt", "taxReviewedAt", "qrPrintedAt", "dismissedAt"] as const) await markSetup(b.id, mark);
  }

  const accounts = [
    ["demo.manager@panda.test", "演示经理", "branch_manager", "zh", branch.id],
    ["demo.manager.en@panda.test", "Demo Manager", "branch_manager", "en", branch.id],
    ["demo.staff@panda.test", "演示店员", "branch_staff", "zh", branch.id],
    ["demo.admin@panda.test", "演示总部", "hq_admin", "zh", null],
  ] as const;
  const staff = [];
  for (const [email, name, role, locale, branchId] of accounts) staff.push(await createStaff({ email, name, role, locale, branchId, password }));
  const manager = staff[0]!.id;
  const id = (code: string) => must(tables.get(code), `没有桌 ${code}`);

  console.log("造过去 14 天的记录…");
  await history(branch.id, ["A1", "A3", "A4", "A11", "B3", "P1"].map(id), 5, manager, true);
  if (other) {
    const otherTables = (await db.execute<{ id: number }>(sql`SELECT id FROM dining_tables WHERE branch_id = ${other.id} ORDER BY id`)).rows.map((r) => r.id);
    await history(other.id, otherTables, 3, staff[3]!.id, false);
  }

  console.log("造今晚的现场…");
  const open = async (code: string, minutesAgo: number, partySize: number) =>
    (await openTable(branch.id, { tableId: id(code), partySize, openedBy: manager }, at(-minutesAgo))).id;
  const served = async (sessionId: number, count: number, minutesAgo: number) => markBatchServed(branch.id, await order(branch.id, sessionId, count, minutesAgo), at(-Math.max(1, minutesAgo - 8)));
  /** 下一单并只出前 done 道。 */
  const partly = async (sessionId: number, count: number, minutesAgo: number, done: number, note?: string) => {
    const batch = await order(branch.id, sessionId, count, minutesAgo, note);
    for (const line of (await lineIds(batch)).slice(0, done)) await markLineServed(branch.id, line, at(-1));
  };

  // 用餐中：不同阶段，出单页上有不同年龄的票
  await open("A1", 6, 2);
  await partly(await open("A2", 22, 2), 2, 4, 0);
  await partly(await open("A3", 40, 4), 4, 18, 2, "不要香菜");
  const a4 = await open("A4", 55, 3);
  await served(a4, 3, 48);
  await partly(a4, 2, 2, 0, "Less ice please");
  await served(await open("A5", 75, 4), 4, 66);
  await partly(await open("B1", 30, 2), 3, 12, 1);
  await partly(await open("B2", 65, 2), 2, 25, 0);
  await served(await open("B3", 15, 4), 2, 11);
  await partly(await open("P1", 50, 8), 7, 27, 3);
  await served(await open("A14", 35, 4), 3, 28);
  // 超时、要翻台、昨天忘了关
  await served(await open("A6", 125, 4), 3, 110);
  await served(await open("A7", 112, 2), 2, 100);
  await served(await open("P2", 104, 7), 6, 92);
  await served(await open("A8", 22 * 60, 2), 2, 22 * 60 - 10);
  // 待清台：一张太久了
  for (const [code, ago] of [["A9", 25], ["A10", 3], ["B4", 7]] as const) await closeSession(branch.id, await open(code, 80, 2), at(-ago));

  console.log("造订座…");
  await book(branch.id, id("A7"), slot(1), 2, 0); // 订座时间快到了，桌上的人还没走
  await book(branch.id, id("A11"), slot(20), 5, 1, "需要一张儿童椅");
  await book(branch.id, id("A12"), slot(35), 4, 2, "Peanut allergy");
  await book(branch.id, id("B5"), slot(15), 2, 3);
  await book(branch.id, id("P3"), slot(45), 10, 4, "生日聚餐，想要靠里的包间");
  await book(branch.id, id("A5"), slot(150), 4, 5);
  await book(branch.id, id("A13"), slot(180), 4, 6);
  await book(branch.id, id("B7"), slot(120), 3, 7);
  const tomorrow = 24 * 60;
  for (const [i, code] of ["A3", "A4", "A11", "B3", "P4", "A16"].entries()) await book(branch.id, id(code), slot(tomorrow + (i - 3) * 30), 2 + (i % 3), i + 4);
  return { branchName: branch.name.zh ?? branch.name.en, tableCount: tables.size, accounts: accounts.map(([email, name]) => ({ email, name })), password };
}
