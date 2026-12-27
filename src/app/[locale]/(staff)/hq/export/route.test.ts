import { inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { db, pool } from "@/lib/db";
import { bills } from "@/modules/billing/schema"; // eslint-disable-line no-restricted-imports -- 测试造账单 / 清理数据
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试造 / 清门店数据
import { diningTables } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { tableSessions } from "@/modules/qr-ordering/schema"; // eslint-disable-line no-restricted-imports -- 测试造会话 / 清理数据
import { reservations } from "@/modules/reservation/schema"; // eslint-disable-line no-restricted-imports -- 测试造预订 / 清理数据
import { createArea, createTable } from "@/modules/branch-tables";

// 登录态用假的（角色可切换，null = 未登录），其余走真实 service 和数据库。
const who = vi.hoisted(() => ({ staff: null as null | { id: number; name: string; role: "hq_admin" | "branch_manager" | "branch_staff"; branchId: number | null } }));
vi.mock("@/modules/auth", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/modules/auth")>();
  return {
    ...original,
    getCurrentStaff: vi.fn(async () => who.staff),
    requireRole: vi.fn(async (min: "branch_staff" | "branch_manager" | "hq_admin") => {
      if (!who.staff || !original.hasRole(who.staff, min)) throw new Error("FORBIDDEN");
      return who.staff;
    }),
  };
});
// 测试环境没有 react-server 条件，next-intl/server 的 getTranslations 不可用：换成同一份 messages 的 createTranslator。
vi.mock("next-intl/server", async () => {
  const { createTranslator } = await import("next-intl");
  return {
    getTranslations: async ({ locale, namespace }: { locale: "en" | "zh"; namespace: string }) => {
      const messages = (await import(`../../../../../../messages/${locale}.json`)).default;
      return createTranslator({ locale, messages, namespace } as never);
    },
  };
});
const { GET } = await import("./route");

const suffix = Math.random().toString(36).slice(2, 8);
const branchName = `=Export ${suffix}`;
let branchId = 0;

beforeAll(async () => {
  const [b] = await db.insert(branches).values({ slug: `exp-${suffix}`, name: { en: branchName, zh: `导出店 ${suffix}` }, timezone: "Asia/Singapore" }).returning();
  branchId = b!.id;
  const area = await createArea(branchId, { name: { en: "Hall" } });
  const table = await createTable(branchId, { areaId: area.id, code: "T1", capacityMax: 4 });
  const at = new Date("2026-12-16T10:00:00Z");
  const [s] = await db.insert(tableSessions).values({ branchId, tableId: table.id, status: "cleared", partySize: 2, openedAt: at, closedAt: at, clearedAt: at }).returning();
  await db.insert(bills).values({
    branchId, sessionId: s!.id, orderType: "dine_in", tableCode: "T1", status: "paid", lines: [], subtotalCents: 10_000,
    charges: [{ name: "Service Charge", rateBp: 1000, baseCents: 10_000, amountCents: 1_000 }], totalCents: 11_000, paymentMethod: "card", paidAt: at,
  });
  await db.insert(reservations).values({
    branchId, guestName: "Secret Guest Name", phone: "+6591234567", partySize: 2, startAt: at, endAt: new Date(at.getTime() + 5_400_000),
    status: "completed", locale: "en", idempotencyKey: `exp-${suffix}`,
  });
});

afterAll(async () => {
  await db.delete(bills).where(inArray(bills.branchId, [branchId]));
  await db.delete(reservations).where(inArray(reservations.branchId, [branchId]));
  await db.delete(tableSessions).where(inArray(tableSessions.branchId, [branchId]));
  await db.delete(diningTables).where(inArray(diningTables.branchId, [branchId]));
  await db.delete(branches).where(inArray(branches.id, [branchId]));
  await pool.end();
});

const call = (qs: string, locale = "en") =>
  GET(new Request(`http://localhost/hq/export?${qs}`), { params: Promise.resolve({ locale }) } as Parameters<typeof GET>[1]);
// Response.text() 会按 UTF-8 解码并吞掉开头的 BOM，要检查 BOM 必须读原始字节。
const body = async (res: Response) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(await res.arrayBuffer());
const RANGE = "range=custom&from=2026-12-16&to=2026-12-17";
const hq = { id: 1, name: "HQ", role: "hq_admin" as const, branchId: null };

describe("GET /hq/export", () => {
  test("hq_admin gets a UTF-8 CSV download with BOM, attachment filename and no caching", async () => {
    who.staff = hq;
    const res = await call(`kind=daily&${RANGE}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="panda-tably-daily_2026-12-16_2026-12-17.csv"');
    expect(res.headers.get("cache-control")).toBe("no-store");
    const bytes = new Uint8Array(await res.clone().arrayBuffer());
    expect([...bytes.slice(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const text = await body(res);
    expect(text.startsWith("\uFEFFDate,Branch,")).toBe(true);
    // 门店名以 = 开头：被加了单引号，不会被当成公式；金额是纯数字
    expect(text).toContain(`2026-12-16,'${branchName},110,100,10,1,2,1,1`);
  });

  test("the header row follows the locale (zh), and the branch name is the Chinese one", async () => {
    who.staff = hq;
    const text = await body(await call(`kind=branches&${RANGE}`, "zh"));
    expect(text.startsWith("\uFEFF门店,时区,")).toBe(true);
    expect(text).toContain(`导出店 ${suffix}`);
  });

  test("all three sheets are free of guest names and phone numbers", async () => {
    who.staff = hq;
    for (const kind of ["daily", "branches", "ledger"]) {
      const text = await (await call(`kind=${kind}&${RANGE}`)).text();
      expect(text, kind).not.toMatch(/Secret|6591234567/);
    }
    const ledger = await (await call(`kind=ledger&${RANGE}`)).text();
    expect(ledger).toContain("2026-12-16,");
    expect(ledger).toMatch(/\n2026-12-16,[0-9]+,[0-9.]+,[0-9.]+,[0-9.]+\r?\n/);
  });

  test("branch roles get 403 and anonymous gets 401, with no data in the body", async () => {
    for (const role of ["branch_manager", "branch_staff"] as const) {
      who.staff = { id: 2, name: "M", role, branchId };
      const res = await call(`kind=daily&${RANGE}`);
      expect(res.status, role).toBe(403);
      expect(await res.text()).not.toContain(branchName);
    }
    who.staff = null;
    expect((await call(`kind=daily&${RANGE}`)).status).toBe(401);
  });

  test("bad input is 400, never a silently different range: unknown kind, reversed / impossible / over-long ranges", async () => {
    who.staff = hq;
    const bad = [
      "kind=nope&range=7d",
      "range=7d",
      "kind=daily&range=custom&from=2026-12-17&to=2026-12-16",
      "kind=daily&range=custom&from=2026-02-30&to=2026-03-01",
      "kind=daily&range=custom&from=2026-01-01&to=2026-12-31",
      "kind=daily&range=custom",
      "kind=daily&range=90d",
      "kind=daily&range=",
    ];
    for (const qs of bad) expect((await call(qs)).status, qs).toBe(400);
    // 刚好 92 天可以；presets 可以
    expect((await call("kind=ledger&range=custom&from=2026-10-01&to=2026-12-31")).status).toBe(200);
    expect((await call("kind=ledger&range=30d")).status).toBe(200);
  });
});
