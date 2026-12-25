import type { StaffRole } from "./schema";
import { isDbId } from "@/lib/input";

/** 做权限判断需要的最小员工信息。 */
export type Actor = { id: number; role: StaffRole; branchId: number | null };

const RANK: Record<StaffRole, number> = { branch_staff: 1, branch_manager: 2, hq_admin: 3 };

/** 角色是否至少达到某一级（总部管理员 > 分店经理 > 分店员工）。 */
export const hasRole = (actor: Actor, min: StaffRole) => RANK[actor.role] >= RANK[min];

/** 总部管理员能进所有门店；分店经理和员工只能进自己挂靠的门店。 */
export const canAccessBranch = (actor: Actor, branchId: number) =>
  isDbId(branchId) && (actor.role === "hq_admin" || actor.branchId === branchId); // 乱写的门店 id 谁都进不去

/** 登录后的默认落地页。 */
export const landingPath = (actor: Actor) => (actor.role === "hq_admin" ? "/hq" : `/branch/${actor.branchId}`);

export type PathDecision =
  | { kind: "public" } // 与员工鉴权无关的路径（C 端页面等）
  | { kind: "allow" }
  | { kind: "login" } // 未登录，去登录页
  | { kind: "forbidden" } // 已登录但无权限，返回 403
  | { kind: "redirect"; to: string }; // 已登录还访问登录页，送回工作台

/**
 * 按路径判断员工权限（proxy 在渲染前调用，确保返回真实的 401/403 状态码）。
 * 页面和 server action 内部还会再查一次（requireBranchAccess 等），这里不是唯一防线。
 */
export function decidePath(pathname: string, actor: Actor | null): PathDecision {
  if (pathname === "/login") return actor ? { kind: "redirect", to: landingPath(actor) } : { kind: "allow" };

  if (pathname === "/hq" || pathname.startsWith("/hq/")) {
    if (!actor) return { kind: "login" };
    return actor.role === "hq_admin" ? { kind: "allow" } : { kind: "forbidden" };
  }

  const branch = pathname.match(/^\/branch(?:\/([^/]*))?(?:\/|$)/);
  if (branch) {
    if (!actor) return { kind: "login" };
    if (!branch[1]) return { kind: "redirect", to: landingPath(actor) }; // 光秃秃的 /branch：送回自己的工作台
    const id = Number(branch[1]);
    if (!Number.isSafeInteger(id) || id <= 0) return { kind: "forbidden" };
    if (!canAccessBranch(actor, id)) return { kind: "forbidden" };
    // 门店设置（营业时段等）和日结（全天营业额）只给分店经理及以上，分店员工看不到也进不去。
    const managerOnly = ["settings", "closing"].some((page) => pathname.startsWith(`/branch/${branch[1]}/${page}`));
    if (managerOnly && !hasRole(actor, "branch_manager")) return { kind: "forbidden" };
    return { kind: "allow" };
  }

  return { kind: "public" };
}

/**
 * 登录后跳回的地址只允许站内路径，防止 /login?next=https://evil.example 这类开放重定向。
 */
export function safeNextPath(next: string | null | undefined): string | null {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.startsWith("/\\")) return null;
  try {
    const url = new URL(next, "http://internal.invalid");
    // 要查解析之后的路径：/..//x、/.//x 解析完是 //x，跳转时会被当成另一个域名。
    return url.origin === "http://internal.invalid" && !url.pathname.startsWith("//") ? url.pathname + url.search : null;
  } catch {
    return null;
  }
}

/** 账号管理要判断的目标：角色和门店。新建时是「要建成什么样」，修改时是「改前」和「改后」各判一次。 */
export type StaffTarget = { role: StaffRole; branchId: number | null };

/**
 * 谁能管谁的账号：总部管理员管所有人；分店经理只能管自己门店的分店员工（不含经理、不含总部管理员、不含别的门店）。
 * 分店员工不能管任何人。这是账号管理的唯一权限规则，列表、新建、修改、停用、重置密码都走它。
 */
export const canManageStaff = (actor: Actor, target: StaffTarget) =>
  actor.role === "hq_admin" ||
  (actor.role === "branch_manager" && target.role === "branch_staff" && target.branchId !== null && target.branchId === actor.branchId);
