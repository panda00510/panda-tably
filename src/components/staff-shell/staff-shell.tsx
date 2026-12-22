import { getLocale } from "next-intl/server";
import { localize } from "@/i18n/localized-text";
import { logoutAction, requireStaff, saveMyLocaleAction } from "@/modules/auth";
import { getBranch, listBranches } from "@/modules/branches";
import { StaffNav, type NavBranch } from "./staff-nav";

/**
 * 后台外壳的数据部分（服务端）：当前员工 + 他能进的门店。
 * 读会话 cookie 属于运行时数据，调用方要把它放在 <Suspense> 里（fallback 用 StaffNavSkeleton）。
 */
export async function StaffShell() {
  const [staff, locale] = await Promise.all([requireStaff(), getLocale()]);

  // 总部管理员能进所有门店（含已停业的，方便查看和恢复）；分店角色只看到自己那一家。
  const rows =
    staff.role === "hq_admin"
      ? await listBranches({ includeInactive: true })
      : [await getBranch(staff.branchId!)].filter((b) => b !== null);
  const branches: NavBranch[] = rows.map((b) => ({ id: b.id, name: localize(b.name, locale), allNames: Object.values(b.name ?? {}).join(" "), isActive: b.isActive }));

  return (
    <StaffNav
      staff={{ name: staff.name, role: staff.role, branchId: staff.branchId }}
      branches={branches}
      logoutAction={logoutAction}
      saveLocaleAction={saveMyLocaleAction}
    />
  );
}
