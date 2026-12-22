// 「营业日」的口径在 branches 模块（businessDays）：订座列表、时间轴、候位、日结、看板同一套。这里只是订座模块内部的简写。
import { currentBusinessDate as branchBusinessDate, getBusinessDays, type Branch } from "@/modules/branches";

/** 营业日 date 覆盖的时间段 [from, to)。 */
export async function businessDayRange(branch: Branch, date: string): Promise<{ from: Date; to: Date }> {
  const [{ from, to }] = (await getBusinessDays(branch, date, date)) as [{ from: Date; to: Date }];
  return { from, to };
}

/** now 属于哪个营业日。 */
export const currentBusinessDate = (branch: Branch, now = new Date()): Promise<string> => branchBusinessDate(branch, now);
