import { listTaxRules, ORDER_TYPES, replaceTaxRules, seedDefaultTaxRules } from "@/modules/billing";
import { getBranch, getSetupState, getWeeklyHours, markSetup, replaceWeeklyHours } from "@/modules/branches";
import { getBookingRules, updateBookingRules } from "@/modules/reservation";
import { db } from "@/lib/db";

/** 来源门店可复制的设置；来源不存在返回 null。读在事务外做，写的那个事务才不用另要连接。 */
export async function readBranchSettings(fromId: number) {
  if (!(await getBranch(fromId))) return null;
  const [hours, rules, tax, state] = await Promise.all([getWeeklyHours(fromId), getBookingRules(fromId), listTaxRules(fromId), getSetupState(fromId)]);
  return { hours, rules, tax, state };
}

/** 把读好的设置写给另一家门店，全部走调用方的事务。来源确认过规则 / 税费的话，新店也算确认过。 */
export async function writeBranchSettings(
  { hours, rules, tax, state }: NonNullable<Awaited<ReturnType<typeof readBranchSettings>>>,
  toId: number,
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
): Promise<void> {
  await replaceWeeklyHours(toId, hours, tx);
  await updateBookingRules(toId, rules, tx);
  for (const type of ORDER_TYPES) if (tax[type].length > 0) await replaceTaxRules(toId, type, tax[type], tx);
  await seedDefaultTaxRules(toId, tx); // 来源没配过的类型补默认值
  if (state.rulesReviewedAt) await markSetup(toId, "rulesReviewedAt", tx);
  if (state.taxReviewedAt) await markSetup(toId, "taxReviewedAt", tx);
}

/**
 * 把一家现有门店的每周营业时间、订座规则、税费复制给另一家。要么全复制要么都不动。来源不存在什么都不做。
 * 调用方负责权限（只有总部管理员能开店）。
 */
export async function copyBranchSettings(fromId: number, toId: number): Promise<void> {
  if (fromId === toId) return;
  const settings = await readBranchSettings(fromId);
  if (settings) await db.transaction((tx) => writeBranchSettings(settings, toId, tx));
}
