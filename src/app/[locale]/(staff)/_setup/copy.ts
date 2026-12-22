import { listTaxRules, ORDER_TYPES, replaceTaxRules, seedDefaultTaxRules } from "@/modules/billing";
import { getBranch, getSetupState, getWeeklyHours, markSetup, replaceWeeklyHours } from "@/modules/branches";
import { getBookingRules, updateBookingRules } from "@/modules/reservation";

/**
 * 把一家现有门店的每周营业时间、订座规则、税费复制给另一家（开新店时用）。
 * 来源确认过规则 / 税费的话，新店也算确认过。来源不存在什么都不做。
 * 调用方负责权限（只有总部管理员能开店）。
 */
export async function copyBranchSettings(fromId: number, toId: number): Promise<void> {
  if (fromId === toId || !(await getBranch(fromId))) return;
  const [hours, rules, tax, state] = await Promise.all([getWeeklyHours(fromId), getBookingRules(fromId), listTaxRules(fromId), getSetupState(fromId)]);
  await replaceWeeklyHours(toId, hours);
  await updateBookingRules(toId, rules);
  for (const type of ORDER_TYPES) if (tax[type].length > 0) await replaceTaxRules(toId, type, tax[type]);
  await seedDefaultTaxRules(toId); // 来源没配过的类型补默认值
  if (state.rulesReviewedAt) await markSetup(toId, "rulesReviewedAt");
  if (state.taxReviewedAt) await markSetup(toId, "taxReviewedAt");
}
