import { cookies } from "next/headers";
import { forbidden, notFound, redirect } from "next/navigation";
import { cache } from "react";
import { getBranch } from "@/modules/branches";
import { canAccessBranch, hasRole } from "./policy";
import type { StaffRole } from "./schema";
import { SESSION_COOKIE, validateSession, type Staff } from "./service";

/**
 * 数据访问层的鉴权入口：每个读写业务数据的页面、server action、route handler 都必须先调用这里。
 * proxy 已经按路径拦过一次，但 server action 可以从任何页面路径被调用，所以这里才是最后一道防线。
 * 只能在服务端用：依赖 next/headers，被打进浏览器端代码时 Next 会直接构建失败。
 * 读 cookie 属于运行时数据：在开启 cacheComponents 的页面里，调用它的组件要放在 <Suspense> 里。
 */
export const getCurrentStaff = cache(async (): Promise<Staff | null> => {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  return (await validateSession(token))?.staff ?? null;
});

export async function requireStaff(): Promise<Staff> {
  const staff = await getCurrentStaff();
  if (!staff) redirect("/login");
  return staff;
}

export async function requireRole(min: StaffRole): Promise<Staff> {
  const staff = await requireStaff();
  if (!hasRole(staff, min)) forbidden();
  return staff;
}

export async function requireBranchAccess(branchId: number): Promise<Staff> {
  const staff = await requireStaff();
  if (!canAccessBranch(staff, branchId)) forbidden();
  // 总部能进任何门店，但门店得存在：不然后面的写入撞外键，变成 500。本店员工的门店一定在。
  if (staff.role === "hq_admin" && !(await getBranch(branchId))) notFound();
  return staff;
}
