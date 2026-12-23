// auth 模块的逻辑出口（服务端可用，不含 UI）。界面组件从 "@/modules/auth/components" 导入。
// 注意：current.ts 依赖 next/headers，只能在服务端组件 / server action / route handler 里用。
export { getCurrentStaff, requireBranchAccess, requireRole, requireStaff } from "./current";
export { loginAction, logoutAction, saveMyLocaleAction, type LoginState } from "./actions";
export { canAccessBranch, canManageStaff, decidePath, hasRole, landingPath, safeNextPath, type Actor, type PathDecision } from "./policy";
export {
  createStaff,
  createStaffSchema,
  getActiveStaffActor,
  getStaffNames,
  purgeExpiredSessions,
  SESSION_COOKIE,
  sessionCookieOptions,
  setStaffActive,
  setStaffLocale,
  validateSession,
  type Staff,
} from "./service";
export {
  countActiveStaffByBranch,
  createStaffAccount,
  listStaff,
  resetStaffPassword,
  setStaffAccountActive,
  updateStaffAccount,
  type StaffAccount,
  type StaffAdminError,
  type StaffAdminResult,
} from "./staff-admin";
export { STAFF_ROLES, type StaffRole } from "./schema";
export { seedStaff } from "./seed";
