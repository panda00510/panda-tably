import { dbId } from "@/lib/input";
import { anonymisedPhone } from "@/lib/anonymised";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { getActiveStaffActor } from "@/modules/auth";
import { anonymiseMember, getMember } from "@/modules/members";
import { anonymiseNotificationsByRecipient } from "@/modules/notifications";
import { anonymiseReservationsByPhone, anonymiseWaitlistByPhone, lockPhone } from "@/modules/reservation";
import { auditLog } from "./schema";

export type AnonymiseResult =
  | {
      ok: true;
      /** 之前已经匿名化过（重复点击 / 并发的另一次先做完了）：这次什么都没改，也没写审计。 */
      already: boolean;
      reservations: number;
      notifications: number;
    }
  | { ok: false; error: "forbidden" | "not_found" }
  /** 还有进行中的预订（已确认且没结束，或正在用餐）：一个字都没改，live 是几条。 */
  | { ok: false; error: "live_bookings"; live: number };

const memberIdSchema = dbId;

/**
 * 匿名化一个会员（M6.3，PDPA，决定 D24）。**只有启用中的总部管理员**：操作者的角色每次从数据库重读，不信调用方传来的旧对象。
 *
 * 一个事务里依次走三个模块各自的出口（谁的表谁来改，这里只负责串起来）：
 * 1. reservation：先取手机号锁，查有没有进行中的预订（有就整体拒绝，什么都没改），再清掉预订上的姓名 / 电话 / 备注；
 * 2. notifications：发件箱里这个号码的行——收件人换成墓碑号、客人姓名抹掉、没发出去的标成 dead；
 *    候位名单里还在等的同号行（只有它们留着手机号，见 reservation/waitlist.ts）一并清掉；
 * 3. members：姓名 → 占位、手机号 → 墓碑号（anon:<id>）、记下 anonymised_at；
 * 4. 写一条审计记录（操作者、时间、会员 id、各清了几条，没有个人信息）。
 * 到店 / 取消 / 金额 / 状态 / 时间都不动，所以看板、账单和会员历史的统计不变。
 *
 * 幂等：已经匿名化的会员再调用返回 `already: true`。并发：和同一号码的新订座共用手机号锁，
 * 不是「订座先到 → 被当成进行中的预订拒绝」，就是「匿名化先到 → 订座之后用真实号码建一个全新的会员」，不会复活旧会员；
 * 两个匿名化同时来，后到的等锁、拿到锁后重读会员发现已完成，直接返回 `already`，什么都不碰。
 */
export async function anonymiseMemberData(actorId: number, memberId: unknown, opts: { now?: Date } = {}): Promise<AnonymiseResult> {
  const actor = await getActiveStaffActor(actorId);
  if (!actor || actor.role !== "hq_admin") return { ok: false, error: "forbidden" };
  const id = memberIdSchema.safeParse(memberId);
  if (!id.success) return { ok: false, error: "not_found" };

  return db.transaction(async (tx): Promise<AnonymiseResult> => {
    const found = await getMember(id.data, tx);
    if (!found) return { ok: false, error: "not_found" };
    // 先拿手机号锁再认会员：排队时另一次匿名化做完了，这里什么都不能再动（中间用同一个号新登记的候位是新数据）。
    await lockPhone(tx, found.phone);
    const member = (await getMember(id.data, tx))!;
    if (member.anonymisedAt) return { ok: true, already: true, reservations: 0, notifications: 0 };

    const tombstone = anonymisedPhone(member.id);
    const scrubbed = await anonymiseReservationsByPhone(tx, member.phone, tombstone, opts);
    if (!scrubbed.ok) return { ok: false, error: scrubbed.reason, live: scrubbed.live };
    const notifications = await anonymiseNotificationsByRecipient(tx, member.phone, tombstone);
    const waitlist = await anonymiseWaitlistByPhone(tx, member.phone);

    await anonymiseMember(member.id, tx);

    await tx.insert(auditLog).values({
      brandId: CURRENT_BRAND_ID,
      actorStaffId: actor.id,
      action: "member.anonymise",
      targetType: "member",
      targetId: member.id,
      meta: { reservations: scrubbed.scrubbed, notifications, waitlist },
    });
    return { ok: true, already: false, reservations: scrubbed.scrubbed, notifications };
  });
}
