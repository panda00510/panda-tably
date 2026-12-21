import { addDays } from "@/lib/time";
import { getBranchAvailability } from "./service";

/**
 * 从 `fromDate` 的次日起往后找最多 `limit` 个还有可订时段的日子（门店本地日期，升序），给食客页「这天订满了，试试这些日子」用。
 * 只扫 `scanDays` 天（默认 14）；超出订座规则的最远天数、休息日、满座的日子 getBranchAvailability 都返回空，自然被跳过。
 * ponytail: 并行扫 14 天 = 约 14 组查询，只在「当天没有可订时段」时才调用；要更省再做按月汇总的单次查询。
 */
export async function getNextAvailableDates(
  branchId: number,
  fromDate: string,
  partySize: number,
  opts: { limit?: number; scanDays?: number; now?: Date } = {},
): Promise<string[]> {
  const { limit = 3, scanDays = 14, now } = opts;
  const dates = Array.from({ length: scanDays }, (_, i) => addDays(fromDate, i + 1));
  const results = await Promise.all(dates.map((d) => getBranchAvailability(branchId, d, partySize, now)));
  return dates.filter((_, i) => results[i]!.length > 0).slice(0, limit);
}
