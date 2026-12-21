import { and, asc, eq, like, lte, sql } from "drizzle-orm";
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

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`send timed out after ${ms}ms`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

/**
 * 投递一批到期的通知。可以同时跑任意多个 worker：
 * `FOR UPDATE SKIP LOCKED` 让每一行在同一时刻只会被一个 worker 拿到，别的 worker 直接跳过它。
 * 行锁一直持有到事务提交，所以 worker 中途崩溃 = 事务回滚 = 这批行原样回到待投递（至少一次投递，
 * 重复靠适配器的 idempotencyKey 去重）。
 * 失败：按 backoffMs 退避重试，满 MAX_ATTEMPTS 次或遇到 PermanentDeliveryError 进入 dead（保留 last_error，等人工处理）。
 * ponytail: 整批在一个事务里串行发送，limit 默认 20；吞吐不够时改成「先领取（写租约时间）、事务外发送、再回写」。
 * dedupeKeyPrefix 只处理该前缀的行（按业务分流，测试里用来隔离别的测试写进来的行）。
 */
export async function processDueNotifications(
  opts: { adapter?: WhatsAppAdapter; now?: Date; limit?: number; dedupeKeyPrefix?: string; sendTimeoutMs?: number } = {},
): Promise<ProcessResult> {
  const { adapter = logAdapter, now = new Date(), limit = 20, dedupeKeyPrefix, sendTimeoutMs = DEFAULT_SEND_TIMEOUT_MS } = opts;
  const result: ProcessResult = { sent: 0, retried: 0, dead: 0 };

  await db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(notificationOutbox)
      .where(
        and(
          eq(notificationOutbox.brandId, CURRENT_BRAND_ID),
          eq(notificationOutbox.status, "pending"),
          lte(notificationOutbox.nextAttemptAt, now),
          dedupeKeyPrefix ? like(notificationOutbox.dedupeKey, `${dedupeKeyPrefix.replace(/[\\%_]/g, "\\$&")}%`) : undefined,
        ),
      )
      .orderBy(asc(notificationOutbox.nextAttemptAt), asc(notificationOutbox.id))
      .limit(limit)
      .for("update", { skipLocked: true });

    for (const row of rows) {
      const where = eq(notificationOutbox.id, row.id);
      try {
        const text = renderMessage(row.template as TemplateName, row.locale, row.params as never);
        const bodyParams = templateBodyParams(row.template as TemplateName, row.locale, row.params as never);
        const { providerMessageId } = await withTimeout(
          adapter.send({ to: row.recipient, text, template: row.template, locale: row.locale, bodyParams, idempotencyKey: row.dedupeKey }),
          sendTimeoutMs,
        );
        await tx
          .update(notificationOutbox)
          .set({ status: "sent", attempts: row.attempts + 1, sentAt: now, providerMessageId, lastError: null })
          .where(where);
        result.sent++;
      } catch (e) {
        const attempts = row.attempts + 1;
        const dead = e instanceof PermanentDeliveryError || attempts >= MAX_ATTEMPTS;
        const lastError = (e instanceof Error ? e.message : String(e)).slice(0, 500);
        await tx
          .update(notificationOutbox)
          .set({
            attempts,
            lastError,
            ...(dead ? { status: "dead" } : { nextAttemptAt: new Date(now.getTime() + backoffMs(attempts)) }),
          })
          .where(where);
        if (dead) result.dead++;
        else result.retried++;
      }
    }
  });
  return result;
}

export const PROVIDER_STATUSES = ["sent", "delivered", "read", "failed"] as const;
export type ProviderStatus = (typeof PROVIDER_STATUSES)[number];

/**
 * 记录渠道回调报告的最新状态；返回有没有找到对应的通知。
 * 只记录，不改 status（失败后要不要重发是运营决定）。
 * ponytail: 后到的回调直接覆盖；渠道回调可能乱序（read 先于 delivered），接真实渠道时按状态先后只前进不后退。
 */
export async function recordProviderStatus(providerMessageId: string, status: ProviderStatus): Promise<boolean> {
  const rows = await db
    .update(notificationOutbox)
    .set({ providerStatus: status })
    .where(and(eq(notificationOutbox.brandId, CURRENT_BRAND_ID), eq(notificationOutbox.providerMessageId, providerMessageId)))
    .returning({ id: notificationOutbox.id });
  return rows.length > 0;
}

/**
 * 匿名化某个收件人的通知（M6.3，PDPA）：收件人 → 墓碑号，参数里的客人姓名 → 占位，错误信息里出现过的号码抹掉。
 * 没发出去的（pending）从此不会再发（收件人没了）：直接标成 dead，原因写在 last_error；已发出 / 已死的只清个人信息，状态、次数、时间、渠道回执原样保留。
 * 返回动了几行。调用方（privacy 模块）在同一个事务里和会员、预订的清理一起调用。
 */
export async function anonymiseNotificationsByRecipient(exec: Executor, recipient: string, replacementRecipient: string): Promise<number> {
  const rows = await exec
    .update(notificationOutbox)
    .set({
      recipient: replacementRecipient,
      params: sql`CASE WHEN ${notificationOutbox.params} ? 'guestName' THEN jsonb_set(${notificationOutbox.params}, '{guestName}', to_jsonb(${ANONYMISED_NAME}::text)) ELSE ${notificationOutbox.params} END`,
      status: sql`CASE WHEN ${notificationOutbox.status} = 'pending' THEN 'dead' ELSE ${notificationOutbox.status} END`,
      lastError: sql`CASE WHEN ${notificationOutbox.status} = 'pending' THEN 'recipient anonymised before delivery' ELSE replace(${notificationOutbox.lastError}, ${recipient}, '') END`,
    })
    .where(and(eq(notificationOutbox.brandId, CURRENT_BRAND_ID), eq(notificationOutbox.recipient, recipient)))
    .returning({ id: notificationOutbox.id });
  return rows.length;
}
