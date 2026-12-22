"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { isDbId } from "@/lib/input";
import { requireRole } from "@/modules/auth";
import { seedDefaultTaxRules } from "@/modules/billing";
import { copyBranchSettings } from "../../_setup/copy";
import {
  branchFormError,
  branchInputFromForm,
  createBranch,
  setBranchActive,
  updateBranch,
  type BranchFormState,
} from "@/modules/branches";

// 总部的门店管理操作。server action 可被任何页面调用，所以每个都先自己检查权限。
// 门店名和停业状态也显示在侧栏（后台布局里），改完要让布局重新渲染，否则侧栏还是旧的。
const refreshStaffShell = () => revalidatePath("/", "layout");

export async function createBranchAction(_prev: BranchFormState, form: FormData): Promise<BranchFormState> {
  await requireRole("hq_admin");
  if (!(form instanceof FormData)) return {};
  let id: number;
  try {
    id = (await createBranch(branchInputFromForm(form))).id;
  } catch (e) {
    return branchFormError(e, form);
  }
  // 从现有门店复制营业时段、订座规则和税费（选了才复制）。
  const from = Number(form.get("copyFrom"));
  if (isDbId(from)) await copyBranchSettings(from, id);
  // 新门店没有税费规则就不能结账：补上新加坡默认值（经理可在「税费」页改）。已有的不动。
  await seedDefaultTaxRules(id);
  refreshStaffShell();
  // 带进开店清单：接下来要做什么一目了然。
  redirect(`/branch/${id}/settings/setup`);
}

export async function updateBranchAction(id: number, _prev: BranchFormState, form: FormData): Promise<BranchFormState> {
  await requireRole("hq_admin");
  if (!(form instanceof FormData)) return {};
  if (!isDbId(id)) redirect("/hq/branches");
  let updated;
  try {
    updated = await updateBranch(id, branchInputFromForm(form)); // 表单里的 slug 会被校验丢弃：创建后不可改
  } catch (e) {
    return branchFormError(e, form);
  }
  if (!updated) redirect("/hq/branches"); // 门店已不存在
  refreshStaffShell();
  // 带回提交的值：React 会在提交后把表单重置为 defaultValue，这样字段停在刚保存的内容上。
  return { savedAt: Date.now(), values: Object.fromEntries([...form.entries()].map(([k, v]) => [k, String(v)])) };
}

export async function setBranchActiveAction(id: number, isActive: boolean) {
  await requireRole("hq_admin");
  if (!isDbId(id) || typeof isActive !== "boolean") return;
  await setBranchActive(id, isActive);
  refreshStaffShell();
}
