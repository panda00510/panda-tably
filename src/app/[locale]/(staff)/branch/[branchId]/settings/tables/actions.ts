"use server";

import { refresh } from "next/cache";
import { forbidden } from "next/navigation";
import { z } from "zod";
import type { LocalizedText } from "@/i18n/localized-text";
import { dbId } from "@/lib/input";
import { requireBranchAccess, requireRole } from "@/modules/auth";
import {
  createArea,
  createTable,
  deleteArea,
  moveTable,
  placeTable,
  regenerateQrToken,
  tablesActionError,
  updateArea,
  type TablesActionResult,
} from "@/modules/branch-tables";
import type { TableEdit, TableInput } from "@/modules/branch-tables/components";
import { setTableActiveGuarded } from "@/modules/qr-ordering";
import { updateTableGuarded } from "@/modules/reservation";

// 桌台设置的操作，只给分店经理及以上（总部管理员也可以）。server action 可以被任何页面调用，
// 所以每个都先自己查权限，再把门店 id 一路传进 service：别家门店的区域、桌台 id 改不动。
// 成功后 refresh() 让当前页面重新取数。

async function run(branchId: number, op: () => Promise<unknown>): Promise<TablesActionResult> {
  if (!Number.isSafeInteger(branchId) || branchId <= 0) forbidden();
  await requireBranchAccess(branchId);
  await requireRole("branch_manager");
  let result: unknown;
  try {
    result = await op();
  } catch (e) {
    const failed = tablesActionError(e);
    refresh(); // 多半是别人刚改过：页面换成现在的样子，提示才对得上
    return failed;
  }
  if (result === null || result === false) return { ok: false, error: "notFound" };
  refresh();
  const id = typeof result === "object" && result !== null && "id" in result && typeof result.id === "number" ? result.id : undefined;
  return { ok: true, id };
}

export const createAreaAction = async (branchId: number, name: LocalizedText) => run(branchId, () => createArea(branchId, { name }));
export const renameAreaAction = async (branchId: number, id: number, name: LocalizedText) => run(branchId, () => updateArea(branchId, dbId.parse(id), { name }));
export const deleteAreaAction = async (branchId: number, id: number) => run(branchId, () => deleteArea(branchId, dbId.parse(id)));
export const createTableAction = async (branchId: number, input: TableInput) => run(branchId, () => createTable(branchId, input));
export const updateTableAction = async (branchId: number, id: number, input: TableEdit) => run(branchId, () => updateTableGuarded(branchId, dbId.parse(id), input));
export const moveTableAction = async (branchId: number, id: number, x: number, y: number) => run(branchId, () => moveTable(branchId, dbId.parse(id), { x, y }));
export const placeTableAction = async (branchId: number, id: number) => run(branchId, () => placeTable(branchId, dbId.parse(id)));
export const setTableActiveAction = async (branchId: number, id: number, isActive: boolean) => run(branchId, () => setTableActiveGuarded(branchId, dbId.parse(id), z.boolean().parse(isActive))); // 有活会话（用餐中 / 待清台）的桌不能归档（D10）
export const regenerateQrAction = async (branchId: number, id: number) => run(branchId, () => regenerateQrToken(branchId, dbId.parse(id)));
