import { createHash } from "node:crypto";
import { and, asc, eq, inArray, like, lt, lte, notExists, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { ANONYMISED_NAME } from "@/lib/anonymised";
import { db, type Db } from "@/lib/db";
import { CURRENT_BRAND_ID } from "@/lib/db/columns";
import { logAdapter, PermanentDeliveryError, type WhatsAppAdapter } from "./adapter";
import { OUTBOX_CHANNELS, notificationOutbox } from "./schema";
import { renderMessage, TEMPLATE_NAMES, templateBodyParams, type TemplateName, type TemplateParams } from "./templates";

/** 数据库连接，或调用方的事务。入队必须传调用方的事务，通知才和业务数据一起提交 / 回滚。 */
export type Executor = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

export const MAX_ATTEMPTS = 5;
const BASE_BACKOFF_MS = 60_000;
const MAX_BACKOFF_MS = 60 * 60_000;
const DEFAULT_SEND_TIMEOUT_MS = 15_000;
/** 订座开始超过这么久，关于它的通知就过时了（和订座页算「迟到」同一个口径，也容得下临时来电、当场开始的订座）。 */
const STALE_AFTER_START_MS = 15 * 60_000;

/** 第 n 次失败后等多久再试：1、2、4、8 分钟…封顶 1 小时。 */
export const backoffMs = (failedAttempts: number) => Math.min(BASE_BACKOFF_MS * 2 ** (failedAttempts - 1), MAX_BACKOFF_MS);

const enqueueSchema = z.object({
  channel: z.enum(OUTBOX_CHANNELS),
  recipient: z.string().regex(/^\+[1-9]\d{7,14}$/, "recipient must be E.164"),
  template: z.enum(TEMPLATE_NAMES),
  locale: z.string().min(2).max(10),
  dedupeKey: z.string().min(1).max(200),
});

export type EnqueueInput<T extends TemplateName = TemplateName> = {
  channel: (typeof OUTBOX_CHANNELS)[number];
  recipient: string;
  template: T;
  locale: string;
  params: TemplateParams[T];
  dedupeKey: string;
};

/**
 * 在调用方的事务里写一条待投递通知。入参不合法抛 ZodError（调用方事务随之回滚，宁可不订成也不丢通知）。
 * dedupeKey 已存在时什么也不做，返回 false。
 */
export async function enqueueNotification<T extends TemplateName>(input: EnqueueInput<T>, exec: Executor): Promise<boolean> {
  const { params, ...head } = input;
  const data = enqueueSchema.parse(head);
  const rows = await exec
    .insert(notificationOutbox)
    .values({ ...data, params: params as Record<string, string | number>, brandId: CURRENT_BRAND_ID })
    .onConflictDoNothing()
    .returning({ id: notificationOutbox.id });
  return rows.length > 0;
}

export type ProcessResult = { sent: number; retried: number; dead: number };

/** 领取后比发送超时多留的余量：这段时间里别的 worker 不会碰这一行。 */
const LEASE_MARGIN_MS = 60_000;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`send timed out after ${ms}ms`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

/**
 * 领取一条到期的通知：把 next_attempt_at 推到租约到期时间、次数加一，立刻提交。返回的是领取前的行。
 * 次数在领取时就记：进程在发送途中被杀、或结果一直写不进库时没有机会回写，不在这里记就会永远重发。
 * `FOR UPDATE SKIP LOCKED` + 「已领取的不再到期」让同一行同一时刻只归一个 worker。
 *
 * D42：同一收件人按入队顺序（id）发。前面还有 pending 的（到期未发、发送中、退避中都算）就不领后面的，
 * 否则客人可能先收到「已取消」再收到「已确认」；前一条 sent 或 dead 后自然放行。别的收件人不受影响。
 * 查前面那几条不带 dedupeKeyPrefix：顺序是按收件人的，和按业务分流无关。
 */
function claimNext(dueAt: Date, leaseUntil: Date, dedupeKeyPrefix: string | undefined) {
  const earlier = alias(notificationOutbox, "earlier");
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(notificationOutbox)
      .where(
        and(
          eq(notificationOutbox.brandId, CURRENT_BRAND_ID),
          eq(notificationOutbox.status, "pending"),
          lte(notificationOutbox.nextAttemptAt, dueAt),
          dedupeKeyPrefix ? like(notificationOutbox.dedupeKey, `${dedupeKeyPrefix.replace(/[\\%_]/g, "\\$&")}%`) : undefined,
          notExists(
            tx
              .select({ id: earlier.id })
              .from(earlier)
              .where(
                and(
                  eq(earlier.brandId, CURRENT_BRAND_ID),
                  eq(earlier.status, "pending"),
                  eq(earlier.recipient, notificationOutbox.recipient),
                  lt(earlier.id, notificationOutbox.id),
                ),
              ),
          ),
        ),
      )
      .orderBy(asc(notificationOutbox.nextAttemptAt), asc(notificationOutbox.id))
      .limit(1)
      // of：只锁要领取的这一行。
      .for("update", { of: notificationOutbox, skipLocked: true });
    if (row) await tx.update(notificationOutbox).set({ nextAttemptAt: leaseUntil, attempts: row.attempts + 1 }).where(eq(notificationOutbox.id, row.id));
    return row;
  });
}

/**
 * 投递一批到期的通知（最多 limit 条）。可以同时跑任意多个 worker。
 * 每条分三步：领取（租约）→ **事务外**发送 → 回写。渠道再慢也不占数据库连接和行锁。
 * worker 在发送途中崩溃：行仍是 pending，租约到期后被重新领取（至少一次投递，重复靠适配器的 idempotencyKey 去重）。
 * 回写带着自己的租约时间：租约已经过期、被别人领走时，迟到的结果不覆盖别人的。
 * 失败：按 backoffMs 退避重试，满 MAX_ATTEMPTS 次或遇到 PermanentDeliveryError 进入 dead（保留 last_error，等人工处理）。
 * 次数包括没记下结果的那些：满 MAX_ATTEMPTS 次仍是 pending 的，不再发，直接 dead（可能其实已经送到过）。
 * 过时（params.startAt 过了 STALE_AFTER_START_MS，比如停机很久才启动、或一直重试到订座时间之后）：不发，直接 dead，last_error 写明。
 * ponytail: 串行发送，一批最慢 limit × 发送超时；吞吐不够时并发处理几条，或多开几个 worker。
 * dedupeKeyPrefix 只处理该前缀的行（按业务分流，测试里用来隔离别的测试写进来的行）。
 * signal 中止后不再领新的：停机时只等正在发的那一条，不会因为整批发不完被强杀、把发到一半的再发一遍。
 */
export async function processDueNotifications(
  opts: { adapter?: WhatsAppAdapter; now?: Date; limit?: number; dedupeKeyPrefix?: string; sendTimeoutMs?: number; signal?: AbortSignal } = {},
): Promise<ProcessResult> {
  const { adapter = logAdapter, now = new Date(), limit = 20, dedupeKeyPrefix, sendTimeoutMs = DEFAULT_SEND_TIMEOUT_MS } = opts;
  const result: ProcessResult = { sent: 0, retried: 0, dead: 0 };
  // 一批可能跑很久：租约、退避、发出时间都按这一条自己的时刻算，不能用批次开始时间。
  const clock = () => opts.now ?? new Date();

  for (let i = 0; i < limit && !opts.signal?.aborted; i++) {
    const leaseUntil = new Date(clock().getTime() + sendTimeoutMs + LEASE_MARGIN_MS);
    const row = await claimNext(now, leaseUntil, dedupeKeyPrefix);
    if (!row) break;
    const mine = and(eq(notificationOutbox.id, row.id), eq(notificationOutbox.nextAttemptAt, leaseUntil));
    const expired = Date.parse(String(row.params.startAt)) + STALE_AFTER_START_MS < clock().getTime();
    if (expired || row.attempts >= MAX_ATTEMPTS) {
      const lastError = expired
        ? "expired: the booking time had passed, not sent"
        : `no result recorded after ${row.attempts} attempts (worker stopped mid-send or the result could not be saved), may have been delivered`;
      await db
        .update(notificationOutbox)
        // 这次没有发，次数还原。
        .set({ status: "dead", attempts: row.attempts, lastError })
        .where(and(mine, eq(notificationOutbox.status, "pending")));
      result.dead++;
      continue;
    }
    const attempts = row.attempts + 1;

    let providerMessageId: string;
    try {
      const text = renderMessage(row.template as TemplateName, row.locale, row.params as never);
      const bodyParams = templateBodyParams(row.template as TemplateName, row.locale, row.params as never);
      ({ providerMessageId } = await withTimeout(
        adapter.send({ to: row.recipient, text, template: row.template, locale: row.locale, bodyParams, idempotencyKey: row.dedupeKey }),
        sendTimeoutMs,
      ));
    } catch (e) {
      const dead = e instanceof PermanentDeliveryError || attempts >= MAX_ATTEMPTS;
      const lastError = (e instanceof Error ? e.message : String(e)).slice(0, 500);
      await db
        .update(notificationOutbox)
        .set({ attempts, lastError, ...(dead ? { status: "dead" } : { nextAttemptAt: new Date(clock().getTime() + backoffMs(attempts)) }) })
        // 发送途中被匿名化的行已经是 dead：不复活，也不写可能带号码的错误信息。
        .where(and(mine, eq(notificationOutbox.status, "pending")));
      if (dead) result.dead++;
      else result.retried++;
      continue;
    }
    // 发出去了就如实记录（哪怕途中被匿名化标成 dead）。这一步写失败会抛给 worker，租约到期后重发。
    await db.update(notificationOutbox).set({ status: "sent", attempts, sentAt: clock(), providerMessageId, lastError: null }).where(mine);
    result.sent++;
  }
  return result;
}

export const PROVIDER_STATUSES = ["sent", "delivered", "read", "failed"] as const;
export type ProviderStatus = (typeof PROVIDER_STATUSES)[number];

/** 状态只进不退：后面的比前面的新。failed 排在 delivered 之前——已经送达 / 已读的消息不会再变成失败。 */
const STATUS_ORDER: ProviderStatus[] = ["sent", "failed", "delivered", "read"];

/**
 * 记录渠道回调报告的状态；返回有没有找到对应的通知。回调可能乱序到达（read 先于 delivered），晚到的旧状态忽略。
 * 只记录，不改 status（失败后要不要重发是运营决定）。
 */
export async function recordProviderStatus(providerMessageId: string, status: ProviderStatus): Promise<boolean> {
  const order = sql`ARRAY[${sql.join(STATUS_ORDER.map((s) => sql`${s}`), sql`, `)}]::text[]`;
  const current = notificationOutbox.providerStatus;
  const rows = await db
    .update(notificationOutbox)
    .set({ providerStatus: sql`CASE WHEN array_position(${order}, ${current}) > array_position(${order}, ${status}::text) THEN ${current} ELSE ${status}::text END` })
    .where(and(eq(notificationOutbox.brandId, CURRENT_BRAND_ID), inArray(notificationOutbox.providerMessageId, [providerMessageId, hashedMessageId(providerMessageId)])))
    .returning({ id: notificationOutbox.id });
  return rows.length > 0;
}

/** 匿名化后存的渠道消息编号；和 anonymiseNotificationsByRecipient 里的 SQL 算法一致。 */
const hashedMessageId = (id: string) => `sha256:${createHash("sha256").update(id).digest("hex")}`;

/**
 * 匿名化某个收件人的通知（M6.3，PDPA）：收件人 → 墓碑号，参数里的客人姓名 → 占位，错误信息里出现过的号码抹掉。
 * 没发出去的（pending）从此不会再发（收件人没了）：直接标成 dead，原因写在 last_error（正在发送中的那一条拦不住，发成功会照实记成 sent）；已发出 / 已死的只清个人信息，状态、次数、时间、渠道回执原样保留。
 * 渠道消息编号换成哈希：WhatsApp 的编号解开能看到收件人号码；哈希后晚到的回执仍对得上（recordProviderStatus 两种都认）。
 * 返回动了几行。调用方（privacy 模块）在同一个事务里和会员、预订的清理一起调用。
 */
export async function anonymiseNotificationsByRecipient(exec: Executor, recipient: string, replacementRecipient: string): Promise<number> {
  const rows = await exec
    .update(notificationOutbox)
    .set({
      recipient: replacementRecipient,
      providerMessageId: sql`'sha256:' || encode(sha256(convert_to(${notificationOutbox.providerMessageId}, 'UTF8')), 'hex')`,
      params: sql`CASE WHEN ${notificationOutbox.params} ? 'guestName' THEN jsonb_set(${notificationOutbox.params}, '{guestName}', to_jsonb(${ANONYMISED_NAME}::text)) ELSE ${notificationOutbox.params} END`,
      status: sql`CASE WHEN ${notificationOutbox.status} = 'pending' THEN 'dead' ELSE ${notificationOutbox.status} END`,
      lastError: sql`CASE WHEN ${notificationOutbox.status} = 'pending' THEN 'recipient anonymised before delivery' ELSE replace(${notificationOutbox.lastError}, ${recipient}, '') END`,
    })
    .where(and(eq(notificationOutbox.brandId, CURRENT_BRAND_ID), eq(notificationOutbox.recipient, recipient)))
    .returning({ id: notificationOutbox.id });
  return rows.length;
}
