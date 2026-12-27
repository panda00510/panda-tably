import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { db, pool } from "@/lib/db";
import { createArea, createTable } from "@/modules/branch-tables";
import { diningTables, tableBlocks } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createBranch, replaceWeeklyHours } from "@/modules/branches";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { applyStatusCallback } from "@/modules/notifications";
import { reservations } from "@/modules/reservation/schema"; // eslint-disable-line no-restricted-imports -- 测试造 / 清预订

// 接口对畸形输入的处理（M28.2）：一律给业务结果或 4xx，不许抛出去变 500。
vi.mock("@/modules/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/auth")>()),
  getCurrentStaff: vi.fn(async () => ({ id: 1, role: "hq_admin", branchId: null })),
}));
const booking = await import("./api/book/[slug]/reservations/route");
const retime = await import("./api/book/r/[code]/time/route");

const slug = `api-input-${Math.random().toString(36).slice(2, 8)}`;
const CODE = [...slug].reduce((s, c) => s + c.charCodeAt(0).toString(16), "").padEnd(24, "0").slice(-24);
let branchId = 0;

beforeAll(async () => {
  branchId = (await createBranch({ slug, name: { en: "API input" } })).id;
  await replaceWeeklyHours(branchId, [{ weekday: 5, opensAt: "18:00", closesAt: "22:00" }]);
  const area = await createArea(branchId, { name: { en: "Hall" } });
  await createTable(branchId, { areaId: area.id, code: "A1", capacityMax: 4 });
  await db.insert(reservations).values({
    branchId,
    publicCode: CODE,
    idempotencyKey: slug,
    guestName: "Guest",
    phone: "+6591234567",
    partySize: 2,
    locale: "en",
    startAt: new Date("2099-12-18T19:00:00+08:00"),
    endAt: new Date("2099-12-18T20:30:00+08:00"),
  });
});
afterAll(async () => {
  await db.delete(reservations).where(eq(reservations.branchId, branchId));
  const tables = await db.select({ id: diningTables.id }).from(diningTables).where(eq(diningTables.branchId, branchId));
  for (const t of tables) await db.delete(tableBlocks).where(eq(tableBlocks.tableId, t.id));
  await db.delete(diningTables).where(eq(diningTables.branchId, branchId));
  await db.delete(branches).where(eq(branches.id, branchId));
  await pool.end();
});

const post = (body: unknown) => new Request("http://test/x", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

// 年份不是四位（门店时区里的 10000 年）或小于 1000 时，日期运算会抛 RangeError。
const BAD_TIMES = ["9999-12-31T23:59:59Z", "0999-06-01T12:00:00Z", "0000-01-01T00:00:00Z"];

describe("订座接口收到离谱的年份", () => {
  test.each(BAD_TIMES)("新订座 %s → 不受理，不抛错", async (startAt) => {
    const res = await booking.POST(
      post({ startAt, partySize: 2, guestName: "G", phone: "91234567", locale: "en", idempotencyKey: `${slug}-new` }),
      { params: Promise.resolve({ slug }) } as never,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: false, reason: "invalid" });
  });

  test.each(BAD_TIMES)("自助改时间 %s → 不受理，不抛错", async (startAt) => {
    const res = await retime.POST(post({ startAt }), { params: Promise.resolve({ code: CODE }) } as never);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: false, reason: "slot_unavailable" });
  });
});

test("WhatsApp 回执的消息编号含 NUL → 400，不是 500", async () => {
  const meta = { object: "whatsapp_business_account", entry: [{ changes: [{ value: { statuses: [{ id: "a\u0000b", status: "delivered" }] } }] }] };
  expect((await applyStatusCallback(JSON.stringify({ events: [{ messageId: "a\u0000b", status: "delivered" }] }))).status).toBe(400);
  expect((await applyStatusCallback(JSON.stringify(meta))).status).toBe(400);
});
