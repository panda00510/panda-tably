import { cookies, headers } from "next/headers";
import { forbidden, notFound, redirect } from "next/navigation";
import { cache } from "react";
import { getBranch } from "@/modules/branches";
import { canAccessBranch, hasRole } from "./policy";
import type { StaffRole } from "./schema";
import { SESSION_COOKIE, sessionCookieOptions, validateSession, type Staff } from "./service";

/**
 * 数据访问层的鉴权入口：每个读写业务数据的页面、server action、route handler 都必须先调用这里。
 * proxy 已经按路径拦过一次，但 server action 可以从任何页面路径被调用，所以这里才是最后一道防线。
 * 只能在服务端用：依赖 next/headers，被打进浏览器端代码时 Next 会直接构建失败。
 * 读 cookie 属于运行时数据：在开启 cacheComponents 的页面里，调用它的组件要放在 <Suspense> 里。
 */
export const getCurrentStaff = cache(async (): Promise<Staff | null> => {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const session = await validateSession(token);
  // 续了数据库里的会话就同时续浏览器 cookie：proxy 不处理 /api，只靠轮询的页面否则会在第 7 天掉线。
  if (session?.renewedUntil) {
    try {
      jar.set(SESSION_COOKIE, token, sessionCookieOptions(session.renewedUntil));
    } catch {
      // 服务端组件渲染时不许写 cookie（会抛错）。那种页面请求先过了 proxy，cookie 已经在那里写过。
    }
  }
  return session?.staff ?? null;
});

// 点按钮时登录已失效：记下人在哪一页（server action 请求的 Referer），重新登录后回去。跳不跳得回去由 loginAction 再校验。
async function loginUrl() {
  const from = (await headers()).get("referer");
  if (!from || !URL.canParse(from)) return "/login";
  const { pathname, search } = new URL(from);
  return `/login?next=${encodeURIComponent(pathname + search)}`;
}

export async function requireStaff(): Promise<Staff> {
  const staff = await getCurrentStaff();
  if (!staff) redirect(await loginUrl());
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
