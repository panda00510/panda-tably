import { zonedParts } from "@/lib/time";
import type { Branch } from "@/modules/branches";
import { currentBusinessDate } from "./business-day";
import { listReservationsOnDate } from "./manage";
import type { ReservationBoardData } from "./manage-types";
import { getTimeline } from "./timeline";
import { getWaitlist } from "./waitlist";

/** 订座管理页的数据。不指定营业日就是今天的：营业日一换，轮询拿到的就是新的一天。权限由调用方先查。 */
export async function getReservationBoard(branch: Branch, requested?: string, now = new Date()): Promise<ReservationBoardData> {
  const today = await currentBusinessDate(branch, now);
  const date = requested ?? today;
  const [rows, timeline, waitlist] = await Promise.all([listReservationsOnDate(branch.id, date), getTimeline(branch.id, date, now), getWaitlist(branch.id, now)]);
  return { date, today, calendarToday: zonedParts(now, branch.timezone).date, now: now.getTime(), rows, timeline: timeline!, waitlist };
}
