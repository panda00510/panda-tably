import { zonedParts } from "@/lib/time";
import { canBeBooked, getWeeklyHours, listSpecialDates, type Branch } from "@/modules/branches";
import { listTables } from "@/modules/branch-tables";

/** 这家店现在收不收在线订座：刚开的店还没设营业时间或桌台时，对食客要说得过去，而不是「7 天内没有空位」。 */
export async function isBookable(branch: Branch): Promise<boolean> {
  const today = zonedParts(new Date(), branch.timezone).date;
  const [weekly, special, tables] = await Promise.all([getWeeklyHours(branch.id), listSpecialDates(branch.id, { from: today }), listTables(branch.id)]);
  return canBeBooked({ weeklyPeriods: weekly.length, openSpecialDates: special.filter((d) => d.periods.length > 0).length, activeTables: tables.length });
}
