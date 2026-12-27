import { and, count, eq, gte, inArray, lt, ne } from "drizzle-orm";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { addDays, zonedParts, zonedToUtc } from "@/lib/time";
import { getBranch, isStillOpen } from "@/modules/branches";
import { nearestSlots } from "./availability";
import { ACTIVE, LIMITS, type Reservation } from "./create";
import { cancelReservation, minutesOf, moveReservation, NoTableLeft } from "./manage";
import { getNextAvailableDates } from "./next-dates";
import { lockPhone } from "./phone-lock";
import { isPublicCode } from "./public";
import { MAX_GUEST_CHANGES } from "./rules";
import { reservations } from "./schema";
import { findBookableSlot, getBranchAvailability } from "./service";

/*
 * 客人自助取消 / 改时间（D28）。凭确认页的公开编号操作，不另设密码。
 * 只有 confirmed 且还没到开始时间的预订能动。改时间按新订座的口径校验（营业时间、提前量、可订范围、在线人数、每号每天上限），
 * 但用餐时长沿用预订原来的（规则之后改了也一样，和员工改时间一致）。占桌仍由数据库排他约束裁决；新时间被占时原预订原样保留。
 */

export type GuestResult =
  /** changed = false：已经是这个结果（重复点击、重试）。 */
  | { ok: true; changed: boolean }
  | { ok: false; reason: "not_found" | "not_confirmed" | "started" | "change_limit" | "slot_unavailable" | "phone_limit" }
  | { ok: false; reason: "slot_taken"; alternatives: Date[] };

type Reason = Extract<GuestResult, { ok: false }>["reason"];
const no = (reason: Exclude<Reason, "slot_taken">): GuestResult => ({ ok: false, reason });

async function findByCode(code: string): Promise<Reservation | null> {
  if (!isPublicCode(code)) return null;
  const [row] = await db
    .select()
    .from(reservations)
    .where(and(eq(reservations.brandId, CURRENT_BRAND_ID), eq(reservations.publicCode, code)));
  return row ?? null;
}

const locked = (r: Reservation, now: Date) => (r.status !== "confirmed" ? "not_confirmed" : now >= r.startAt ? "started" : null);

export async function cancelByGuest(code: string, opts: { now?: Date } = {}): Promise<GuestResult> {
  const r = await findByCode(code);
  if (!r) return no("not_found");
  // 和员工取消走同一条路（释放占桌、写取消通知）；「开始前」的限制在它的行锁里判断。
  const res = await cancelReservation(r.branchId, r.id, { now: opts.now ?? new Date(), beforeStartOnly: true });
  if (res.ok) return { ok: true, changed: res.changed };
  return no(res.reason === "too_late" ? "started" : res.reason === "not_found" ? "not_found" : "not_confirmed");
}

/** 改时间面板可选的起点：和新订座同一套规则，这条预订自己占的桌算空着。 */
export async function getGuestChangeSlots(code: string, date: string, now = new Date()): Promise<{ slots: Date[]; nextDates: string[] }> {
  const r = await findByCode(code);
  if (!r || locked(r, now) || r.guestChanges >= MAX_GUEST_CHANGES) return { slots: [], nextDates: [] };
  const all = await getBranchAvailability(r.branchId, date, r.partySize, now, { ignoreReservationId: r.id, durationMinutes: minutesOf(r) });
  const slots = all.filter((s) => s.getTime() !== r.startAt.getTime());
  const nextDates = slots.length === 0 ? await getNextAvailableDates(r.branchId, date, r.partySize, { now, moving: r }) : [];
  return { slots, nextDates };
}

export async function changeTimeByGuest(code: string, newStartAt: Date, opts: { now?: Date } = {}): Promise<GuestResult> {
  const now = opts.now ?? new Date();
  const r0 = await findByCode(code);
  if (!r0) return no("not_found");

  // 事务外先判一次（省掉白做的查询），事务里行锁下再判一次（裁决）。
  const settled = (r: Reservation): GuestResult | null => {
    // 已经是目标时间（连点、超时后重试）：就算那个时间已经到了，上一次也是办成了的。
    if (r.status === "confirmed" && r.startAt.getTime() === newStartAt.getTime()) return { ok: true, changed: false };
    const why = locked(r, now);
    if (why) return no(why);
    return r.guestChanges >= MAX_GUEST_CHANGES ? no("change_limit") : null;
  };
  const early = settled(r0);
  if (early) return early;

  const branch = await getBranch(r0.branchId);
  if (!branch?.isActive) return no("slot_unavailable");
  const tz = branch.timezone;
  const durationMinutes = minutesOf(r0);
  const found = await findBookableSlot(r0.branchId, tz, newStartAt, r0.partySize, now, { durationMinutes });
  if (!found) return no("slot_unavailable");
  const { date, ctx } = found;
  const localDate = (instant: Date) => zonedParts(instant, tz).date;

  try {
    return await db.transaction(async (tx): Promise<GuestResult> => {
      await lockPhone(tx, r0.phone); // 和新订座同一把锁、同样的顺序：先手机号，再预订行，再门店行
      const [r] = await tx.select().from(reservations).where(eq(reservations.id, r0.id)).for("update");
      if (!r) return no("not_found");
      const late = settled(r);
      if (late) return late;
      const endAt = new Date(newStartAt.getTime() + durationMinutes * 60_000);
      if (!(await isStillOpen(tx, r.branchId, date, { start: newStartAt, end: endAt }))) return no("slot_unavailable");

      // 挪到另一天时，那天的「每号每店上限」和新订座一样算。
      const day = localDate(newStartAt);
      if (day !== localDate(r.startAt)) {
        const [same] = await tx
          .select({ n: count() })
          .from(reservations)
          .where(
            and(
              eq(reservations.brandId, CURRENT_BRAND_ID),
              eq(reservations.phone, r.phone),
              eq(reservations.branchId, r.branchId),
              ne(reservations.id, r.id),
              inArray(reservations.status, ACTIVE),
              gte(reservations.startAt, zonedToUtc(day, 0, tz)),
              lt(reservations.startAt, zonedToUtc(addDays(day, 1), 0, tz)),
            ),
          );
        if ((same?.n ?? 0) >= LIMITS.perPhonePerDay) return no("phone_limit");
      }

      await moveReservation(tx, r, {
        branch,
        tables: ctx.tables,
        startAt: newStartAt,
        durationMs: durationMinutes * 60_000,
        turnoverMs: ctx.rules.turnoverMinutes * 60_000,
        guestChanges: r.guestChanges + 1,
      });
      return { ok: true, changed: true };
    });
  } catch (e) {
    if (!(e instanceof NoTableLeft)) throw e;
    const next = await getBranchAvailability(r0.branchId, date, r0.partySize, now, { ignoreReservationId: r0.id, durationMinutes });
    return { ok: false, reason: "slot_taken", alternatives: nearestSlots(next.filter((s) => s.getTime() !== r0.startAt.getTime()), newStartAt) };
  }
}
