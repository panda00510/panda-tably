// 「营业日」：跨午夜营业时，周五晚的 00:30 仍算周五。订座列表、时间轴、候位都按这一个口径切天。
import { addDays, zonedParts, zonedToUtc } from "@/lib/time";
import { getOpenIntervals, type Branch } from "@/modules/branches";

/**
 * 营业日 date 覆盖的时间段 [from, to)：默认是门店本地 0 点到次日 0 点；前一个营业日跨午夜延续进来的那截归前一天，
 * 本营业日跨到次日的那截归本天。相邻两天首尾相接，任何瞬间恰好属于一天。
 */
export async function businessDayRange(branch: Branch, date: string): Promise<{ from: Date; to: Date }> {
  const [before, today] = await Promise.all([getOpenIntervals(branch, addDays(date, -1)), getOpenIntervals(branch, date)]);
  const atLeast = (day: string, intervals: { end: Date }[]) =>
    new Date(Math.max(zonedToUtc(day, 0, branch.timezone).getTime(), ...intervals.map((i) => i.end.getTime())));
  return { from: atLeast(date, before), to: atLeast(addDays(date, 1), today) };
}

/** now 属于哪个营业日。 */
export async function currentBusinessDate(branch: Branch, now = new Date()): Promise<string> {
  const today = zonedParts(now, branch.timezone).date;
  const { from } = await businessDayRange(branch, today);
  return now < from ? addDays(today, -1) : today;
}
