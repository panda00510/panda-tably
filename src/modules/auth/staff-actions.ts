"use server";

import { refresh } from "next/cache";
import { requireRole } from "./current";
import { createStaffAccount, resetStaffPassword, setStaffAccountActive, updateStaffAccount, type StaffAdminResult } from "./staff-admin";

// 员工账号管理的 server action。server action 可被任何页面调用，所以每个都先自己查角色；
// 「管得了谁」（本店、不含经理、不能动自己……）由 service 按数据库里的最新数据再判断一次。
// 入参一律当成不可信的原始数据，由 service 的 zod schema 校验。结果只有错误码，不带任何账号数据。

async function run(op: (actorId: number) => Promise<StaffAdminResult>): Promise<StaffAdminResult> {
  const me = await requireRole("branch_manager");
  const result = await op(me.id);
  // changed：面板后面的列表换成最新数据，面板里「载入最新内容」就读它。
  if (result.ok || result.error === "changed") refresh();
  return result.ok ? { ok: true } : { ok: false, error: result.error };
}

export async function createStaffAction(input: unknown) {
  return run((id) => createStaffAccount({ id }, input));
}
export async function updateStaffAction(staffId: number, input: unknown) {
  return run((id) => updateStaffAccount({ id }, staffId, input));
}
export async function setStaffActiveAction(staffId: number, isActive: boolean) {
  return run((id) => setStaffAccountActive({ id }, staffId, isActive));
}
export async function resetStaffPasswordAction(staffId: number, password: string) {
  return run((id) => resetStaffPassword({ id }, staffId, password));
}
