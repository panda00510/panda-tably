import { and, count, eq, gt, gte, inArray, lt } from "drizzle-orm";
import { z } from "zod";
import { routing, type Locale } from "@/i18n/routing";
import { localize } from "@/i18n/localized-text";
import { dbId, textInput } from "@/lib/input";
import { db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { isUniqueViolation } from "@/lib/db/errors";
import { getEnv } from "@/lib/env";
import { createRateLimiter } from "@/lib/rate-limit";
import { addDays, zonedParts, zonedToUtc } from "@/lib/time";
import { getBranch, isStillOpen } from "@/modules/branches";
import { createBlock, listBlocks, TableNotFoundError, TableSlotTakenError, type Executor } from "@/modules/branch-tables";
import { upsertMember } from "@/modules/members";
import { enqueueNotification } from "@/modules/notifications";
import { nearestSlots } from "./availability";
import { normalizePhone } from "./phone";
import { lockPhone } from "./phone-lock";
import { reservations } from "./schema";
import { findBookableSlot, getBranchAvailability } from "./service";

export type Reservation = typeof reservations.$inferSelect;

/**
 * 防刷上限（默认假设，老板没拍板前按这些来，改数字即可）：
 * - 同一手机号、同一门店、同一个本地日期最多 2 个有效预订（午市 + 晚市各一个）；
 * - 同一手机号全品牌最多 6 个还没开始的有效预订；
 * - 限流：同一手机号 10 分钟内最多 8 次尝试，同一 IP（调用方传入）10 分钟内最多 30 次（商场 / 门店 Wi-Fi 会多人共用一个 IP，所以放得宽）。
 *   幂等重放不计入限流。限流是内存计数，只在单进程内有效（见 lib/rate-limit.ts）；手机号上限在数据库里，是硬上限。
 */
export const LIMITS = { perPhonePerDay: 2, perPhoneUpcoming: 6, phoneAttempts: 8, ipAttempts: 30, windowMs: 10 * 60_000 } as const;
const phoneRate = createRateLimiter({ limit: LIMITS.phoneAttempts, windowMs: LIMITS.windowMs });
const ipRate = createRateLimiter({ limit: LIMITS.ipAttempts, windowMs: LIMITS.windowMs });

export const ACTIVE = ["confirmed", "seated"] as const;

export const phoneField = z.string().max(40).transform((s, ctx) => {
  const phone = normalizePhone(s);
  if (!phone) ctx.addIssue({ code: "custom", message: "Invalid phone number" });
  return phone ?? "";
});

/** 预订备注：去首尾空白，空 → null，超过 200 字抛 ZodError。创建和员工改预订共用。 */
export const NOTE_MAX = 200;
export const noteField = textInput()
  .trim()
  .max(NOTE_MAX)
  .nullish()
  .transform((s) => s || null);

export const createReservationInput = z.object({
  branchId: dbId,
  /** 预订开始的瞬间，必须正好是可订时段的一个起点。接受 Date 或带时区的 ISO 字符串。 */
  // 字符串只认本世纪（同 dateInput）：年份离谱时后面的日期运算会抛错。
  startAt: z.union([z.date(), z.iso.datetime({ offset: true }).startsWith("20").transform((s) => new Date(s))]),
  partySize: z.int().min(1).max(100),
  guestName: textInput().trim().min(1).max(80),
  phone: phoneField,
  /** 未知语种回落到默认语种，不拒绝订座。 */
  locale: z.string().max(10).transform((l): Locale => ((routing.locales as readonly string[]).includes(l) ? (l as Locale) : routing.defaultLocale)),
  idempotencyKey: z.string().regex(/^[A-Za-z0-9_.:-]{8,128}$/, "Idempotency key must be 8-128 URL-safe characters"),
  /** 备注（儿童椅、过敏等），选填，最长 200 字；空白当作没填（D8）。 */
  note: noteField,
  /** 只有员工代客订座认它（时间轴上点了某张桌的空档）：只订这张桌，订不到就是 slot_taken。 */
  tableId: dbId.optional(),
});
type Input = z.output<typeof createReservationInput>;

export type CreateReservationResult =
  | { ok: true; replayed: boolean; reservation: Reservation; tableId: number | null }
  /** slot_taken：这个时段刚被别人订走（或已满），alternatives 是最近的几个仍可订的起点。 */
  | { ok: false; reason: "slot_taken"; alternatives: Date[] }
  /** slot_unavailable：这个时间本来就不可订（不营业、已过 / 太近 / 太远、人数不符、没有够坐的桌），与有没有被订走无关。 */
  | { ok: false; reason: "slot_unavailable" }
  | { ok: false; reason: "phone_limit" }
  | { ok: false; reason: "rate_limited"; retryAfterSeconds: number }
  /** 同一个幂等键被用来提交了内容不同的请求。 */
  | { ok: false; reason: "idempotency_conflict" };

/** 事务里没占到桌：抛它让预订行一起回滚。 */
class NoTableLeft extends Error {}
/** 事务里发现同键的预订已存在：抛出去，在事务外按重放处理（事务内不再取别的连接）。 */
class AlreadyExists extends Error {
  constructor(readonly row: Reservation) {
    super("idempotent replay");
  }
}

const localDate = (instant: Date, tz: string) => zonedParts(instant, tz).date;

async function findByKey(key: string, exec: Executor = db) {
  const [row] = await exec
    .select()
    .from(reservations)
    .where(and(eq(reservations.brandId, CURRENT_BRAND_ID), eq(reservations.idempotencyKey, key)));
  return row ?? null;
}

/** 同一个幂等键：内容一致 → 返回原预订；内容不同 → 冲突（不把别人的预订泄露给撞了键的人）。 */
async function replay(row: Reservation, input: Input): Promise<CreateReservationResult> {
  const same =
    row.branchId === input.branchId &&
    row.startAt.getTime() === input.startAt.getTime() &&
    row.partySize === input.partySize &&
    row.phone === input.phone &&
    row.guestName === input.guestName &&
    row.note === input.note;
  if (!same) return { ok: false, reason: "idempotency_conflict" };
  // 占的桌：block 的 ref_id 指回预订；已取消 / 已释放时没有。
  const blocks = await listBlocks(row.branchId, { start: row.startAt, end: new Date(row.startAt.getTime() + 1) });
  const block = blocks.find((b) => b.source === "reservation" && b.refId === row.id);
  return { ok: true, replayed: true, reservation: row, tableId: block?.tableId ?? null };
}

/**
 * 创建预订。预期内的结果都以 `{ ok: false, reason }` 返回（调用方据此给食客提示），不抛错；
 * 入参格式不对抛 ZodError。步骤：
 * 1. 幂等：同一个键 → 同一条预订，不重复创建。
 * 2. 限流（手机号、调用方传入的 clientKey 通常是 IP）。
 * 3. 用 getBranchAvailability 同一套规则校验这个起点（营业时间、特殊日期、提前量、人数、有没有够坐的桌），
 *    但**不看占用**：占用只由数据库说了算，避免读时快照误判成「不可订」。可订时段只是展示，不能信任客户端。
 * 4. 一个事务内：手机号咨询锁 → 门店共享锁并复核营业时间（isStillOpen，和保存营业时间互斥）→ 手机号上限 → upsert 会员 → 写预订 → 按「容量从小到大」依次 createBlock（占桌长度 = 用餐 + 清台缓冲），
 *    撞排他约束就换下一张 → 都占不到则整个事务回滚 → 写 WhatsApp 确认通知到 outbox（同一事务）。
 * 事务里只用 tx，不再取连接池里的别的连接，避免高并发时互相等连接。
 */
export async function createReservation(
  rawInput: unknown,
  opts: { now?: Date; clientKey?: string; /** 员工代客订座（D12）：见 createReservationByStaff。 */ staff?: boolean } = {},
): Promise<CreateReservationResult> {
  const input = createReservationInput.parse(rawInput);
  const now = opts.now ?? new Date();

  const existing = await findByKey(input.idempotencyKey);
  if (existing) return replay(existing, input);

  const staff = opts.staff === true;
  if (!staff) {
    // 先按 IP：被挡下的请求不记到手机号上，否则刷接口的人能顺便把别人的号码锁住。
    let hit = opts.clientKey ? ipRate(`ip:${opts.clientKey}`, now.getTime()) : null;
    if (!hit || hit.ok) hit = phoneRate(`phone:${input.phone}`, now.getTime());
    if (!hit.ok) return { ok: false, reason: "rate_limited", retryAfterSeconds: Math.ceil(hit.retryAfterMs / 1000) };
  }

  const branch = await getBranch(input.branchId);
  if (!branch?.isActive) return { ok: false, reason: "slot_unavailable" };
  const tz = branch.timezone;

  const found = await findBookableSlot(input.branchId, tz, input.startAt, input.partySize, now, { staff });
  if (!found) return { ok: false, reason: "slot_unavailable" };
  const { date, ctx } = found;

  const { rules, tables } = ctx;
  const startAt = input.startAt;
  const endAt = new Date(startAt.getTime() + rules.durationMinutes * 60_000);
  const blockEnd = new Date(endAt.getTime() + rules.turnoverMinutes * 60_000);

  // 候选桌：够坐的、按容量从小到大（同容量按 id）；先用读时快照剔除已被占的，剩下的由数据库裁决。
  const busy = new Set((await listBlocks(input.branchId, { start: startAt, end: blockEnd })).map((b) => b.tableId));
  const candidates = tables
    .filter((t) => t.capacityMax >= input.partySize && !busy.has(t.id) && (!staff || input.tableId === undefined || t.id === input.tableId))
    .sort((a, b) => a.capacityMax - b.capacityMax || a.id - b.id);

  const slotTaken = async (): Promise<CreateReservationResult> => {
    const next = await getBranchAvailability(input.branchId, date, input.partySize, now, { staff });
    return { ok: false, reason: "slot_taken", alternatives: nearestSlots(next, startAt) };
  };
  if (candidates.length === 0) {
    // 同键的上一次请求（超时后重试时它可能还在跑）刚好在上面的查询之间提交、占走了桌：那是「订上了」，不是「被订走了」。
    const mine = await findByKey(input.idempotencyKey);
    return mine ? replay(mine, input) : slotTaken();
  }

  const dayStart = zonedToUtc(localDate(startAt, tz), 0, tz);
  const dayEnd = zonedToUtc(addDays(localDate(startAt, tz), 1), 0, tz);

  try {
    return await db.transaction(async (tx): Promise<CreateReservationResult> => {
      // 同一手机号的请求在这里排队：上限检查和写入之间没有空档，并发的两个请求不会同时通过「最多 2 个」。
      await lockPhone(tx, input.phone);

      const again = await findByKey(input.idempotencyKey, tx); // 排队期间同键的另一个请求可能已经提交
      if (again) throw new AlreadyExists(again);
      // 上面的校验在事务外：拿门店共享锁再确认一次，免得和「改营业时间 / 停业」同时发生时订进打烊时间。
      if (!(await isStillOpen(tx, input.branchId, date, { start: startAt, end: endAt }))) return { ok: false, reason: "slot_unavailable" };

      const brandPhone = and(eq(reservations.brandId, CURRENT_BRAND_ID), eq(reservations.phone, input.phone));
      const [perDay] = await tx
        .select({ n: count() })
        .from(reservations)
        .where(and(brandPhone, eq(reservations.branchId, input.branchId), inArray(reservations.status, ACTIVE), gte(reservations.startAt, dayStart), lt(reservations.startAt, dayEnd)));
      const [upcoming] = await tx.select({ n: count() }).from(reservations).where(and(brandPhone, eq(reservations.status, "confirmed"), gt(reservations.startAt, now)));
      // 员工代客订座不受防刷上限约束（电话订座、老客一次订几天都是正常的）；占桌的防撞单仍由排他约束裁决。
      if (!staff && ((perDay?.n ?? 0) >= LIMITS.perPhonePerDay || (upcoming?.n ?? 0) >= LIMITS.perPhoneUpcoming)) return { ok: false, reason: "phone_limit" };

      // 会员：同一个事务里按手机号 upsert（拿不到桌回滚时会员也不会留下）。同一手机号的请求已被上面的咨询锁排队，这里不会互相等。
      await upsertMember({ phone: input.phone, name: input.guestName, locale: input.locale, overwriteName: staff }, tx);

      const [row] = await tx
        .insert(reservations)
        .values({
          brandId: CURRENT_BRAND_ID,
          branchId: input.branchId,
          guestName: input.guestName,
          phone: input.phone,
          partySize: input.partySize,
          startAt,
          endAt,
          locale: input.locale,
          idempotencyKey: input.idempotencyKey,
          note: input.note,
        })
        .returning();

      let tableId: number | null = null;
      for (const table of candidates) {
        try {
          await createBlock({ tableId: table.id, start: startAt, end: blockEnd, source: "reservation", refId: row!.id }, tx, input.partySize);
          tableId = table.id;
          break;
        } catch (e) {
          // 被别人抢先占了，或这张桌刚被归档：换下一张。其他错误照常抛出。
          if (!(e instanceof TableSlotTakenError || e instanceof TableNotFoundError)) throw e;
        }
      }
      if (tableId === null) throw new NoTableLeft();

      await enqueueNotification(
        {
          channel: "whatsapp",
          recipient: input.phone,
          template: "reservation_confirmed",
          locale: input.locale,
          params: {
            guestName: input.guestName,
            branchName: localize(ctx.branch.name, input.locale),
            startAt: startAt.toISOString(),
            timeZone: tz,
            partySize: input.partySize,
            publicCode: row!.publicCode,
            confirmUrl: confirmationUrl(row!.publicCode),
          },
          dedupeKey: `reservation:${row!.id}:confirmed`,
        },
        tx,
      );
      return { ok: true, replayed: false, reservation: row!, tableId };
    });
  } catch (e) {
    if (e instanceof NoTableLeft) return slotTaken();
    if (e instanceof AlreadyExists) return replay(e.row, input);
    if (isUniqueViolation(e)) {
      // 另一个手机号的请求恰好用了同一个幂等键并先提交了：按重放规则处理（内容不同就是冲突）。
      const row = await findByKey(input.idempotencyKey);
      if (row) return replay(row, input);
    }
    throw e;
  }
}

/**
 * 员工代客订座（D12，电话订座）：和线上订座走同一条路——同样的选桌（容量最小优先）、同一个占桌排他约束、同一个事务里写会员和通知——
 * 区别只有员工口径：不受最短提前量 / 最远天数 / 在线可订人数限制，不受手机号上限和限流（这些是防刷，不是对员工的限制）。
 * 起点仍必须是合规的可订起点（营业时间、时段格）且不早于现在。调用方（server action）先查分店权限，并给幂等键加 `staff:` 前缀，
 * 和食客的键各占各的命名空间；同一个键重试（员工连点两次）只会得到同一条预订。
 */
export const createReservationByStaff = (rawInput: unknown, opts: { now?: Date } = {}) => createReservation(rawInput, { ...opts, staff: true });

/** 确认页的完整地址；没配 APP_URL 时不给（模板里就不附链接，页面本身仍可用）。改期通知（manage.ts）也用它。 */
export function confirmationUrl(code: string): string | undefined {
  const base = getEnv().APP_URL;
  return base ? `${base}/book/r/${code}` : undefined;
}
