import { countActiveStaffByBranch } from "@/modules/auth";
import { countActiveTablesByBranch } from "@/modules/branch-tables";
import { getSetupState, getWeeklyHours, setupProgress, type SetupProgress, type SetupStep } from "@/modules/branches";
import { getBranchMenu, listItems } from "@/modules/hq-menu";

export type Checklist = SetupProgress & {
  hrefs: Record<SetupStep, string>;
  dismissed: boolean;
  hasTables: boolean;
};

/**
 * 开店清单：能从真实数据推出来的都现查（营业时间、桌台、在售菜品、员工账号），只有「看过规则 / 税费、印过二维码、收起」读记录。
 * ponytail: 每家门店单独查几次，几十家门店以内没问题；再多就让各模块提供按门店分组的查询。
 */
export async function loadChecklists(branchIds: number[], opts: { admin: boolean }): Promise<Map<number, Checklist>> {
  const [staff, tables, brandItems] = await Promise.all([countActiveStaffByBranch(), countActiveTablesByBranch(), listItems()]);
  const entries = await Promise.all(
    branchIds.map(async (id) => {
      const [hours, menu, state] = await Promise.all([getWeeklyHours(id), getBranchMenu(id, { forGuests: true }), getSetupState(id)]);
      const hasTables = (tables.get(id) ?? 0) > 0;
      const base = `/branch/${id}`;
      const checklist: Checklist = {
        ...setupProgress({
          hours: hours.length > 0,
          tables: hasTables,
          menu: menu.some((c) => c.items.length > 0),
          rules: state.rulesReviewedAt !== null,
          tax: state.taxReviewedAt !== null,
          staff: (staff.get(id) ?? 0) > 0,
          qr: hasTables && state.qrPrintedAt !== null,
        }),
        hrefs: {
          hours: `${base}/settings/hours`,
          tables: `${base}/settings/tables`,
          // 品牌一道菜都没有时，分店的菜单页是空的：总部管理员直接去建菜。
          menu: opts.admin && brandItems.length === 0 ? "/hq/menu" : `${base}/menu`,
          rules: `${base}/settings/booking-rules`,
          tax: `${base}/settings/tax`,
          staff: `${base}/settings/staff`,
          qr: `${base}/settings/tables/qr`,
        },
        dismissed: state.dismissedAt !== null,
        hasTables,
      };
      return [id, checklist] as const;
    }),
  );
  return new Map(entries);
}

export const loadChecklist = async (branchId: number, opts: { admin: boolean }) => (await loadChecklists([branchId], opts)).get(branchId)!;
