import { getLocale } from "next-intl/server";
import { localize } from "@/i18n/localized-text";
import { getBranch, listBranches } from "@/modules/branches";
import { requireBranchAccess, requireRole } from "../current";
import { STAFF_ROLES, type StaffRole } from "../schema";
import { listStaff } from "../staff-admin";
import { StaffManager, type StaffRow } from "./staff-manager";

/**
 * 员工账号列表（服务端）。branchId 缺省 = 总部页（全品牌，总部管理员专用）；
 * 有 branchId = 某家门店的页面（本店分店经理，或总部管理员）。
 * 页面和 proxy 已经查过权限，这里再查一次；列表本身由 service 按操作者的最新角色过滤。
 */
export async function StaffAccounts({ branchId }: { branchId?: number }) {
  const me = branchId === undefined ? await requireRole("hq_admin") : (await requireBranchAccess(branchId), await requireRole("branch_manager"));
  const [accounts, allBranches, locale] = await Promise.all([
    listStaff(me, branchId === undefined ? {} : { branchId }),
    branchId === undefined ? listBranches({ includeInactive: true }) : getBranch(branchId).then((b) => (b ? [b] : [])),
    getLocale(),
  ]);

  const rows: StaffRow[] = accounts.map((a) => ({
    id: a.id,
    name: a.name,
    email: a.email,
    role: a.role,
    branchId: a.branchId,
    branchName: a.branchName ? localize(a.branchName, locale) : null,
    locale: a.locale,
    isActive: a.isActive,
    lastLoginAt: a.lastLoginAt?.toISOString() ?? null,
    isSelf: a.isSelf,
    canManage: a.canManage,
  }));
  const creatableRoles: StaffRole[] =
    branchId === undefined ? [...STAFF_ROLES] : me.role === "hq_admin" ? ["branch_manager", "branch_staff"] : ["branch_staff"];

  return (
    <StaffManager
      rows={rows}
      branches={allBranches.filter((b) => b.isActive || accounts.some((a) => a.branchId === b.id)).map((b) => ({ id: b.id, name: localize(b.name, locale) }))}
      creatableRoles={creatableRoles}
      lockedBranchId={branchId ?? null}
      showBranch={branchId === undefined}
    />
  );
}
