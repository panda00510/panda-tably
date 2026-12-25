import { z } from "zod";
import type { AffectedBookings } from "./components/affected-bookings";
import { SlugTakenError } from "./service";

// 门店表单（新建 / 编辑）的提交结果，在 server action 和表单组件之间传递。
export const BRANCH_FIELDS = ["slug", "name", "address", "phone", "timezone"] as const;
export type BranchField = (typeof BRANCH_FIELDS)[number];
export type BranchFieldError = "invalid" | "taken";

export type BranchFormState = {
  fieldErrors?: Partial<Record<BranchField, BranchFieldError>>;
  values?: Record<string, string>; // 出错时回填，免得重填
  savedAt?: number; // 保存成功的时间戳，表单据此弹提示
  affected?: AffectedBookings; // 改时区前要先给人看的预订；有它就还没保存
};

/** 表单字段 → service 入参。多语言字段命名为 name.en、address.zh … */
export function branchInputFromForm(form: FormData) {
  const nested = (prefix: string) =>
    Object.fromEntries(
      [...form.entries()]
        .filter(([k]) => k.startsWith(`${prefix}.`))
        .map(([k, v]) => [k.slice(prefix.length + 1), String(v)]),
    );
  return {
    slug: String(form.get("slug") ?? ""),
    name: nested("name"),
    address: nested("address"),
    phone: String(form.get("phone") ?? ""),
    timezone: String(form.get("timezone") ?? ""),
  };
}

/** service 抛出的校验错误 → 每个字段一个错误码（界面按字段显示固定文案）。其他错误原样抛出。 */
export function branchFormError(e: unknown, form: FormData): BranchFormState {
  const values = Object.fromEntries([...form.entries()].map(([k, v]) => [k, String(v)]));
  if (e instanceof SlugTakenError) return { fieldErrors: { slug: "taken" }, values };
  if (e instanceof z.ZodError) {
    const fieldErrors: BranchFormState["fieldErrors"] = {};
    for (const issue of e.issues) {
      const field = issue.path[0];
      if (BRANCH_FIELDS.includes(field as BranchField)) fieldErrors[field as BranchField] = "invalid";
    }
    return { fieldErrors, values };
  }
  throw e;
}
