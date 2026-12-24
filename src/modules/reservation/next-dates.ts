import { listBlocks, listTables } from "@/modules/branch-tables";
import { getBranch, getOpenIntervalsByDate } from "@/modules/branches";
import { addDays, zonedParts } from "@/lib/time";
import { blockWindow, daySlots, getBookingRules } from "./service";

/**
 * 从 `fromDate` 的次日起往后找最多 `limit` 个还有可订时段的日子（门店本地日期，升序），给食客页「这天订满了，试试这些日子」用。
 * 只扫 `scanDays` 天（默认 14）；超出订座规则的最远天数、休息日、满座的日子没有时段，自然被跳过。
 * 公开接口会调到这里，所以查询条数固定（门店、规则、桌台、每周时段、特殊日期、占用各一条），不能逐日查：连接池只有 10 个。
 */
export async function getNextAvailableDates(
  branchId: number,
  fromDate: string,
  partySize: number,
  opts: { limit?: number; scanDays?: number; now?: Date } = {},
): Promise<string[]> {
  const { limit = 3, scanDays = 14, now = new Date() } = opts;
  const branch = await getBranch(branchId);
  if (!branch?.isActive) return [];
  const rules = await getBookingRules(branchId);
  // 人数不合规则：哪天都不会有，不用往下查。
  if (!Number.isInteger(partySize) || partySize < rules.minParty || partySize > rules.maxParty) return [];

  // 过去的和超出最远天数的日子不用查。
  const today = zonedParts(now, branch.timezone).date;
  const last = addDays(today, rules.maxDaysAhead);
  const dates = Array.from({ length: scanDays }, (_, i) => addDays(fromDate, i + 1)).filter((d) => d >= today && d <= last);
  if (dates.length === 0) return [];

  const [tables, intervals] = await Promise.all([listTables(branchId), getOpenIntervalsByDate(branch, dates)]);
  const open = intervals.flat();
  if (tables.length === 0 || open.length === 0) return [];
  const blocks = await listBlocks(branchId, blockWindow(open, rules));

  return dates
    .filter((date, i) => daySlots({ timeZone: branch.timezone, rules, intervals: intervals[i]!, tables }, date, partySize, now, blocks).length > 0)
    .slice(0, limit);
}
