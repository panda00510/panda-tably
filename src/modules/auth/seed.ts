import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { getActiveBranchBySlug } from "@/modules/branches";
import { hashPassword } from "./password";
import type { StaffRole } from "./schema";
import { staffUsers } from "./schema";

// 本地开发用的测试账号（.test 是保留域名，不会是真实邮箱）。只在开发库里存在，生产环境 seed 脚本拒绝运行。
export const DEV_STAFF_PASSWORD = "panda-dev-password";

const demoStaff: { email: string; name: string; role: StaffRole; branchSlug: string | null; locale: "en" | "zh" }[] = [
  { email: "admin@panda.test", name: "HQ Admin", role: "hq_admin", branchSlug: null, locale: "en" },
  { email: "manager.chinatown@panda.test", name: "陈经理", role: "branch_manager", branchSlug: "chinatown", locale: "zh" },
  { email: "staff.tanjongpagar@panda.test", name: "Aisha", role: "branch_staff", branchSlug: "tanjong-pagar", locale: "en" },
];

/** 可重复执行：按邮箱 upsert，并把密码重置为 DEV_STAFF_PASSWORD。依赖 branches 的种子数据先跑。 */
export async function seedStaff() {
  const passwordHash = await hashPassword(DEV_STAFF_PASSWORD);
  for (const s of demoStaff) {
    const branch = s.branchSlug ? await getActiveBranchBySlug(s.branchSlug) : null;
    if (s.branchSlug && !branch) throw new Error(`Seed branch "${s.branchSlug}" missing; run seedBranches first`);
    const values = { name: s.name, role: s.role, branchId: branch?.id ?? null, locale: s.locale, passwordHash, isActive: true };

    const [existing] = await db
      .select({ id: staffUsers.id })
      .from(staffUsers)
      .where(and(eq(staffUsers.brandId, CURRENT_BRAND_ID), eq(staffUsers.email, s.email)));
    if (existing) await db.update(staffUsers).set(values).where(eq(staffUsers.id, existing.id));
    else await db.insert(staffUsers).values({ ...values, email: s.email, brandId: CURRENT_BRAND_ID });
  }
  return demoStaff.map((s) => `${s.email} (${s.role})`);
}
