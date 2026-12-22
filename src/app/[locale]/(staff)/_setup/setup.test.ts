import { eq, inArray } from "drizzle-orm";
import { afterAll, describe, expect, test, vi } from "vitest";
import { db, pool } from "@/lib/db";
import { countActiveStaffByBranch, createStaff, type StaffRole } from "@/modules/auth";
import { staffUsers } from "@/modules/auth/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { listTaxRules, replaceTaxRules } from "@/modules/billing";
import { createArea, createTable } from "@/modules/branch-tables";
import { diningTables } from "@/modules/branch-tables/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { createBranch, getSetupState, getWeeklyHours, markSetup, replaceWeeklyHours } from "@/modules/branches";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { getBookingRules, updateBookingRules } from "@/modules/reservation";

// 登录态用假的，角色和门店可切换；清单数据走真实 service 和数据库。
const me = vi.hoisted(() => ({ role: "branch_staff" as "branch_staff" | "branch_manager" | "hq_admin", branchId: 0 }));
vi.mock("@/modules/auth", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/modules/auth")>();
  const actor = () => ({ id: 1, name: "T", role: me.role as StaffRole, branchId: me.role === "hq_admin" ? null : me.branchId });
  const deny = () => {
    throw new Error("forbidden");
  };
  return {
    ...real,
    requireRole: vi.fn(async (min: StaffRole) => (real.hasRole(actor(), min) ? actor() : deny())),
    requireBranchAccess: vi.fn(async (id: number) => (real.canAccessBranch(actor(), id) ? actor() : deny())),
  };
});
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
const { dismissSetupAction, markQrPrintedAction } = await import("./actions");
const { copyBranchSettings } = await import("./copy");
const { loadChecklist } = await import("./load");

const suffix = Math.random().toString(36).slice(2, 8);
const ids: number[] = [];
async function branch() {
  const b = await createBranch({ slug: `setup-${suffix}-${ids.length}`, name: { en: "Setup test" } });
  ids.push(b.id);
  return b.id;
}
const done = async (id: number) => (await loadChecklist(id, { admin: true })).steps.filter((s) => s.done).map((s) => s.id);

afterAll(async () => {
  await db.delete(staffUsers).where(inArray(staffUsers.branchId, ids));
  await db.delete(diningTables).where(inArray(diningTables.branchId, ids));
  await db.delete(branches).where(inArray(branches.id, ids)); // 营业时段、规则、税费、清单记录随门店级联删除
  await pool.end();
});

describe("开店清单从真实数据推出来", () => {
  test("新门店什么都没有；做一步勾一步", async () => {
    const id = await branch();
    // 菜单看品牌菜库（新菜默认各店都卖），测试库里可能有别的用例留下的菜，不在这里断言。
    const without = async () => (await done(id)).filter((s) => s !== "menu");
    expect(await without()).toEqual([]);

    await replaceWeeklyHours(id, [{ weekday: 1, opensAt: "11:00", closesAt: "22:00" }]);
    await createTable(id, { areaId: (await createArea(id, { name: { en: "Hall" } })).id, code: "A1", capacityMax: 4 });
    expect(await without()).toEqual(["hours", "tables"]);

    await createStaff({ email: `setup-${suffix}@example.test`, name: "T", password: `pw-${suffix}-long-enough`, role: "branch_staff", branchId: id });
    await markSetup(id, "rulesReviewedAt");
    await markSetup(id, "taxReviewedAt");
    await markSetup(id, "qrPrintedAt");
    expect(await without()).toEqual(["hours", "tables", "rules", "tax", "staff", "qr"]);
    expect((await countActiveStaffByBranch()).get(id)).toBe(1);

    await db.update(staffUsers).set({ isActive: false }).where(eq(staffUsers.branchId, id));
    expect(await without()).not.toContain("staff");
  });

  test("记下的时间不会被第二次覆盖", async () => {
    const id = await branch();
    await markSetup(id, "rulesReviewedAt");
    const first = (await getSetupState(id)).rulesReviewedAt!;
    await new Promise((r) => setTimeout(r, 20));
    await markSetup(id, "rulesReviewedAt");
    expect((await getSetupState(id)).rulesReviewedAt).toEqual(first);
  });
});

describe("权限", () => {
  test("分店员工、别店经理不能收起清单或记打印；本店经理和总部可以", async () => {
    const id = await branch();
    me.branchId = id;
    me.role = "branch_staff";
    await expect(dismissSetupAction(id)).rejects.toThrow("forbidden");
    await expect(markQrPrintedAction(id)).rejects.toThrow("forbidden");
    me.role = "branch_manager";
    me.branchId = id + 100_000;
    await expect(dismissSetupAction(id)).rejects.toThrow("forbidden");
    expect((await getSetupState(id)).dismissedAt).toBeNull();

    me.branchId = id;
    await markQrPrintedAction(id);
    me.role = "hq_admin";
    await dismissSetupAction(id);
    const state = await getSetupState(id);
    expect(state.qrPrintedAt).not.toBeNull();
    expect(state.dismissedAt).not.toBeNull();
  });
});

describe("从现有门店复制设置", () => {
  test("营业时段、订座规则、税费一起带过来，确认过的也算确认过", async () => {
    const from = await branch();
    const hours = [{ weekday: 2, opensAt: "17:00", closesAt: "01:00" }];
    await replaceWeeklyHours(from, hours);
    const rules = { ...(await getBookingRules(from)), durationMinutes: 75, maxParty: 6 };
    await updateBookingRules(from, rules);
    await replaceTaxRules(from, "dine_in", [{ name: "GST", rateBp: 900, cascading: false }]);
    await markSetup(from, "taxReviewedAt");

    const to = await branch();
    await copyBranchSettings(from, to);
    expect(await getWeeklyHours(to)).toEqual(hours);
    expect(await getBookingRules(to)).toEqual(rules);
    const tax = await listTaxRules(to);
    expect(tax.dine_in).toEqual([{ name: "GST", rateBp: 900, cascading: false }]);
    expect(tax.takeaway.length).toBeGreaterThan(0); // 来源没配的类型补默认值
    const state = await getSetupState(to);
    expect(state.taxReviewedAt).not.toBeNull();
    expect(state.rulesReviewedAt).toBeNull(); // 来源没确认过订座规则
  });

  test("来源门店不存在就什么都不做", async () => {
    const to = await branch();
    await copyBranchSettings(2_000_000_000, to);
    expect(await getWeeklyHours(to)).toEqual([]);
  });
});
