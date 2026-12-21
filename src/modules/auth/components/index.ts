// auth 模块的 UI 出口。和逻辑出口分开，proxy / 脚本 / 测试导入逻辑时不会把界面代码带进去。
export { ForbiddenNotice } from "./forbidden-notice";
export { LoginForm } from "./login-form";
export { StaffAccounts } from "./staff-accounts";
