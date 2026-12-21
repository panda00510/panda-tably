// 创建员工账号（生产环境第一个总部管理员就靠它；seed 脚本在生产里拒绝运行，也不应该用它的公开测试密码）。
// 用法：STAFF_EMAIL=… STAFF_NAME=… STAFF_PASSWORD=… [STAFF_ROLE=hq_admin|branch_manager|branch_staff] [STAFF_BRANCH_SLUG=…] [STAFF_LOCALE=en|zh] pnpm staff:create
// 密码只从环境变量读（不走命令行参数，不会进 ps 和 shell 历史；建议 `read -s STAFF_PASSWORD; export STAFF_PASSWORD`），也不会被打印。
import { pool } from "@/lib/db";
import { isUniqueViolation } from "@/lib/db/errors";
import { createStaff, STAFF_ROLES } from "@/modules/auth";
import { getActiveBranchBySlug } from "@/modules/branches";

const { STAFF_EMAIL, STAFF_NAME, STAFF_PASSWORD, STAFF_ROLE = "hq_admin", STAFF_BRANCH_SLUG, STAFF_LOCALE } = process.env;
const role = STAFF_ROLES.find((r) => r === STAFF_ROLE);

try {
  if (!STAFF_EMAIL || !STAFF_NAME || !STAFF_PASSWORD) throw new Error("必须设置 STAFF_EMAIL、STAFF_NAME、STAFF_PASSWORD");
  if (!role) throw new Error(`STAFF_ROLE 必须是 ${STAFF_ROLES.join(" / ")}`);
  const branch = STAFF_BRANCH_SLUG ? await getActiveBranchBySlug(STAFF_BRANCH_SLUG) : null;
  if (STAFF_BRANCH_SLUG && !branch) throw new Error(`找不到门店 ${STAFF_BRANCH_SLUG}（先在总部后台建好门店）`);
  const staff = await createStaff({
    email: STAFF_EMAIL,
    name: STAFF_NAME,
    password: STAFF_PASSWORD,
    role,
    branchId: branch?.id ?? null,
    ...(STAFF_LOCALE ? { locale: STAFF_LOCALE as "en" | "zh" } : {}),
  });
  console.log(`已创建 ${staff.email}（${role}）`);
} catch (e) {
  // 不打印整个错误对象：zod 错误里可能带着输入值。
  console.error(isUniqueViolation(e) ? "该邮箱已存在" : e instanceof Error && e.name !== "ZodError" ? e.message : "输入不合法（邮箱格式、姓名、密码需 10–128 位、角色与门店是否匹配）");
  process.exitCode = 1;
} finally {
  await pool.end();
}
