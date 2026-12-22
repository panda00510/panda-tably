import { describe, expect, test, vi } from "vitest";

// 订座管理和候位的每个 server action 都先查门店权限：别家门店的经理直接被拒，后面什么都不做。
const requireBranchAccess = vi.hoisted(() =>
  vi.fn(async () => {
    throw new Error("forbidden");
  }),
);
vi.mock("@/modules/auth", () => ({ requireBranchAccess }));
const actions = await import("./actions");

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
