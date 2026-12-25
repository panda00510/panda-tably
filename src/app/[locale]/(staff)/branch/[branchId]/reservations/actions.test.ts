import { eq } from "drizzle-orm";
import { afterAll, describe, expect, test, vi } from "vitest";
import { db } from "@/lib/db";
import { createBranch, setBranchActive } from "@/modules/branches";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据

// 订座管理和候位的每个 server action 都先查门店权限：别家门店的经理直接被拒，后面什么都不做。
const requireBranchAccess = vi.hoisted(() =>
  vi.fn(async (): Promise<{ id: number }> => {
    throw new Error("forbidden");
  }),
);
vi.mock("@/modules/auth", () => ({ requireBranchAccess }));
const actions = await import("./actions");
const { changeReservationTime } = await import("@/modules/reservation");

describe("reservation actions", () => {
  test("every action refuses a staff member without access to the branch", async () => {
    const all = Object.entries(actions) as [string, (...args: unknown[]) => Promise<unknown>][];
    expect(all.length).toBeGreaterThanOrEqual(14);
    for (const [name, action] of all) {
      requireBranchAccess.mockClear();
      await expect(action(4242, 1, 1, 1), name).rejects.toThrow("forbidden");
      expect(requireBranchAccess, name).toHaveBeenCalledWith(4242);
    }
  });
});

describe("停业门店", () => {
  let branchId = 0;
  afterAll(() => db.delete(branches).where(eq(branches.id, branchId)));

  test("登记候位、改预订时间说的是「已停业」，不是让人检查输入", async () => {
    branchId = (await createBranch({ slug: `closed-${Date.now()}`, name: { en: "Closed" } })).id;
    await setBranchActive(branchId, false);
    requireBranchAccess.mockResolvedValue({ id: 1 });
    const added = await actions.addWaitAction(branchId, { name: "Alex", partySize: 2, phone: "", note: "", key: "closed-branch-1" });
    expect(added).toMatchObject({ ok: false, reason: "branch_closed" });
    expect(await changeReservationTime(branchId, 1, new Date())).toMatchObject({ ok: false, reason: "branch_closed" });
  });
});
