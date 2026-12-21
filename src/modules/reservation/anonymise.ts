import { and, eq, gt, or, sql } from "drizzle-orm";
import { ANONYMISED_NAME } from "@/lib/anonymised";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { lockPhone, type Tx } from "./phone-lock";
import { reservations } from "./schema";

export type ScrubResult =
  | { ok: true; /** 清理了几条预订。 */ scrubbed: number }
  /** 这个号码还有没结束的预订（已确认且没到结束时间，或正在用餐）：一条都没动。 */
  | { ok: false; reason: "live_bookings"; live: number };

/**
 * 清掉某个手机号名下所有预订上的个人信息（M6.3，PDPA 匿名化）：姓名 → 占位、手机号 → 墓碑号、备注清空。
 * 状态、人数、时间、门店、会话都不动，所以统计、看板、账单不受影响；预订上的手机号和会员的墓碑号一致，会员详情的历史仍然对得上。
 * 调用方传自己的事务，和会员、通知的清理同生共死。
 *
 * 先取手机号咨询锁（和订座同一把）：检查「还有没有进行中的预订」和清理之间，同一个号的新订座插不进来——
 * 要么订座先提交（我们看到它，拒绝），要么我们先提交（订座之后用真实号码建一个全新的会员）。
 * 进行中 = 正在用餐（seated），或已确认且结束时间还没到（未来的和正在进行的）。已确认但早就过了结束时间（没人标未到店）的不算，照常清理。
 * 有进行中的预订时整个返回 live_bookings，什么都不改：让门店先取消或做完它们。
 */
export async function anonymiseReservationsByPhone(tx: Tx, phone: string, replacementPhone: string, opts: { now?: Date } = {}): Promise<ScrubResult> {
  const now = opts.now ?? new Date();
  await lockPhone(tx, phone);
  const mine = and(eq(reservations.brandId, CURRENT_BRAND_ID), eq(reservations.phone, phone));

  const [live] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(reservations)
    .where(and(mine, or(eq(reservations.status, "seated"), and(eq(reservations.status, "confirmed"), gt(reservations.endAt, now)))));
  if ((live?.n ?? 0) > 0) return { ok: false, reason: "live_bookings", live: live!.n };

  const rows = await tx
    .update(reservations)
    .set({ guestName: ANONYMISED_NAME, phone: replacementPhone, note: null })
    .where(mine)
    .returning({ id: reservations.id });
  return { ok: true, scrubbed: rows.length };
}
