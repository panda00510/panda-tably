import { eq, inArray, like } from "drizzle-orm";
import { afterAll, describe, expect, test, vi } from "vitest";
import { db, pool } from "@/lib/db";
import { listTaxRules, replaceTaxRules, seedDefaultTaxRules } from "@/modules/billing";
import { createBranch, getWeeklyHours, replaceWeeklyHours } from "@/modules/branches";
import { branches } from "@/modules/branches/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据
import { getBookingRules, updateBookingRules } from "@/modules/reservation";

vi.mock("@/modules/auth", () => ({ requireRole: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));
// 默认走真实实现；用例里让补默认税费这一步失败一次，模拟建店中途出错。
vi.mock("@/modules/billing", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/modules/billing")>();
  return { ...real, seedDefaultTaxRules: vi.fn(real.seedDefaultTaxRules) };
});
const { createBranchAction } = await import("./actions");

const suffix = Math.random().toString(36).slice(2, 8);
const form = (slug: string, copyFrom?: number) => {
  const f = new FormData();
  f.set("slug", slug);
  f.set("name.en", "Create branch test");
  f.set("timezone", "Asia/Singapore");
  if (copyFrom) f.set("copyFrom", String(copyFrom));
  return f;
};
const bySlug = (slug: string) => db.select({ id: branches.id }).from(branches).where(eq(branches.slug, slug));

afterAll(async () => {
  const mine = await db.select({ id: branches.id }).from(branches).where(like(branches.slug, `%-${suffix}`));
  if (mine.length) await db.delete(branches).where(inArray(branches.id, mine.map((b) => b.id))); // 设置随门店级联删除
  await pool.end();
});

describe("新建门店是一个事务", () => {
  test("中途失败什么都不留下，同一个网址名重试成功，设置带过来", async () => {
    const source = await createBranch({ slug: `src-${suffix}`, name: { en: "Source" } });
    const hours = [{ weekday: 2, opensAt: "17:00", closesAt: "01:00" }];
    await replaceWeeklyHours(source.id, hours);
    const rules = { ...(await getBookingRules(source.id)), durationMinutes: 75 };
    await updateBookingRules(source.id, rules);
    await replaceTaxRules(source.id, "dine_in", [{ name: "GST", rateBp: 900, cascading: false }]);

    const slug = `new-${suffix}`;
    vi.mocked(seedDefaultTaxRules).mockRejectedValueOnce(new Error("boom"));
    // 第一次调用是复制设置里的补默认值：此时门店、营业时间、规则、税费都已写过。
    await expect(createBranchAction({}, form(slug, source.id))).rejects.toThrow("boom");
    expect(await bySlug(slug)).toEqual([]);

    await expect(createBranchAction({}, form(slug, source.id))).rejects.toThrow("redirect:/branch/");
    const [created] = await bySlug(slug);
    expect(await getWeeklyHours(created!.id)).toEqual(hours);
    expect(await getBookingRules(created!.id)).toEqual(rules);
    expect((await listTaxRules(created!.id)).dine_in).toEqual([{ name: "GST", rateBp: 900, cascading: false }]);
  });

  test("网址重名和表单不合法仍显示在对应字段上", async () => {
    const slug = `dup-${suffix}`;
    await createBranch({ slug, name: { en: "Taken" } });
    expect((await createBranchAction({}, form(slug))).fieldErrors).toEqual({ slug: "taken" });
    expect((await createBranchAction({}, form("Bad Slug!"))).fieldErrors).toEqual({ slug: "invalid" });
  });
});
