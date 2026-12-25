"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { isDbId } from "@/lib/input";
import { requireRole } from "@/modules/auth";
import { seedDefaultTaxRules } from "@/modules/billing";
import { readBranchSettings, writeBranchSettings } from "../../_setup/copy";
import {
  branchFormError,
  branchInputFromForm,
  createBranch,
  setBranchActive,
  updateBranch,
  updateBranchSchema,
  type BranchFormState,
} from "@/modules/branches";
import type { AffectedBookings } from "@/modules/branches/components";
import { saveUnlessBookingsLost } from "@/modules/reservation";

// 总部的门店管理操作。server action 可被任何页面调用，所以每个都先自己检查权限。
// 门店名和停业状态也显示在侧栏（后台布局里），改完要让布局重新渲染，否则侧栏还是旧的。
const refreshStaffShell = () => revalidatePath("/", "layout");

export async function createBranchAction(_prev: BranchFormState, form: FormData): Promise<BranchFormState> {
  await requireRole("hq_admin");
  if (!(form instanceof FormData)) return {};
  // 从现有门店复制营业时段、订座规则和税费（选了才复制）。来源在事务外先读好。
  const from = Number(form.get("copyFrom"));
  const settings = isDbId(from) ? await readBranchSettings(from) : null;
  // 建店和初始设置同一个事务：中途失败不留半成品门店，同一个网址名可以直接重试。
  let id: number;
  let branchError: unknown; // 只有建店本身的错误（网址重名、表单不合法）才显示在表单上，其余照常抛出
  try {
    id = await db.transaction(async (tx) => {
      const branch = await createBranch(branchInputFromForm(form), tx).catch((e) => {
        branchError = e;
        throw e;
      });
      if (settings) await writeBranchSettings(settings, branch.id, tx);
      // 新门店没有税费规则就不能结账：补上新加坡默认值（经理可在「税费」页改）。已有的不动。
      await seedDefaultTaxRules(branch.id, tx);
      return branch.id;
    });
  } catch (e) {
    if (e !== branchError) throw e;
    return branchFormError(e, form);
  }
  refreshStaffShell();
  // 带进开店清单：接下来要做什么一目了然。
  redirect(`/branch/${id}/settings/setup`);
}

export async function updateBranchAction(id: number, _prev: BranchFormState, form: FormData): Promise<BranchFormState> {
  await requireRole("hq_admin");
  if (!(form instanceof FormData)) return {};
  if (!isDbId(id)) redirect("/hq/branches");
  // 带回提交的值：React 会在提交后把表单重置为 defaultValue，这样字段停在刚提交的内容上。
  const values = Object.fromEntries([...form.entries()].map(([k, v]) => [k, String(v)]));
  let updated: Awaited<ReturnType<typeof updateBranch>> | undefined;
  try {
    const input = branchInputFromForm(form); // 表单里的 slug 会被校验丢弃：创建后不可改
    const { timezone } = updateBranchSchema.parse(input); // 先校验，别拿不认识的时区去列名单
    // 改时区会让还没到的预订换了钟点：先给人看过（D40）。
    const affected = await saveUnlessBookingsLost(id, { timezone }, form.getAll("confirmed").map(Number), async (tx) => {
      updated = await updateBranch(id, input, tx);
    });
    if (affected) return { affected, values };
  } catch (e) {
    return branchFormError(e, form);
  }
  if (!updated) redirect("/hq/branches"); // 门店已不存在
  refreshStaffShell();
  return { savedAt: Date.now(), values };
}

export async function setBranchActiveAction(id: number, isActive: boolean, confirmed?: number[]): Promise<AffectedBookings | null> {
  await requireRole("hq_admin");
  if (!isDbId(id) || typeof isActive !== "boolean") return null;
  // 停业前先把还没到的预订给人看过（D40）；恢复营业不用查。
  if (isActive) await setBranchActive(id, true);
  else {
    const affected = await saveUnlessBookingsLost(id, { paused: true }, confirmed, (tx) => setBranchActive(id, false, tx));
    if (affected) return affected;
  }
  refreshStaffShell();
  return null;
}
