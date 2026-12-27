import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { getEnv } from "@/lib/env";
import { textInput } from "@/lib/input";
import { PROVIDER_STATUSES, recordProviderStatus, type ProviderStatus } from "./service";

/**
 * WhatsApp 入站回调（已送达 / 已读 / 失败）。两种来源，路由按请求头区分：
 * 1. Meta Cloud API：请求带 `X-Hub-Signature-256: sha256=<hex>`，是用应用密钥（WHATSAPP_APP_SECRET）对**原始请求体字节**做的 HMAC-SHA256，
 *    常数时间比较；载荷是 Meta 的 `entry[].changes[].value.statuses[]` 格式。配置回调地址时 Meta 还会发 GET 握手（WHATSAPP_VERIFY_TOKEN）。
 * 2. 自建 / 测试渠道：请求头 `x-webhook-secret` = WHATSAPP_WEBHOOK_SECRET，载荷是 `{ events: [{ messageId, status }] }`。
 * 密钥只从后端环境变量读，永远不进前端代码或前端构建产物。
 */
export const WEBHOOK_SECRET_HEADER = "x-webhook-secret";
export const SIGNATURE_HEADER = "x-hub-signature-256";
const MIN_SECRET_LENGTH = 16;
export const MAX_BODY_BYTES = 64_000;

const eventSchema = z.object({ messageId: textInput().min(1).max(200), status: z.enum(PROVIDER_STATUSES) });
export const inboundStatusSchema = z.object({ events: z.array(eventSchema).min(1).max(100) });

// Meta 的载荷：只关心 statuses；其余字段（客人发来的消息等）一律忽略。
const metaPayloadSchema = z.looseObject({
  object: z.literal("whatsapp_business_account"),
  entry: z.array(
    z.looseObject({
      changes: z.array(
        z.looseObject({ value: z.looseObject({ statuses: z.array(z.looseObject({ id: textInput().min(1).max(200), status: z.string() })).optional() }) }),
      ),
    }),
  ),
});

export type WebhookGate = { status: 503 | 401; error: string } | null;

const digest = (s: string) => createHash("sha256").update(s).digest();
const isProviderStatus = (s: string): s is ProviderStatus => (PROVIDER_STATUSES as readonly string[]).includes(s);

/** 校验共享密钥。密钥没配置（或太短）= 503，根本不接收；头缺失或不对 = 401。通过返回 null。比较是常数时间的。 */
export function checkWebhookAuth(provided: string | null, secret: string | undefined = getEnv().WHATSAPP_WEBHOOK_SECRET): WebhookGate {
  if (!secret || secret.length < MIN_SECRET_LENGTH) return { status: 503, error: "webhook not configured" };
  if (!provided || !timingSafeEqual(digest(provided), digest(secret))) return { status: 401, error: "unauthorized" };
  return null;
}

/** 校验 Meta 的 X-Hub-Signature-256：HMAC-SHA256(应用密钥, 原始请求体字节)，常数时间比较。头格式不对一律 false。 */
export function verifySignature(rawBody: Uint8Array, header: string | null, appSecret: string): boolean {
  const m = /^sha256=([0-9a-f]{64})$/i.exec(header ?? "");
  if (!m) return false;
  const expected = createHmac("sha256", appSecret).update(rawBody).digest();
  return timingSafeEqual(expected, Buffer.from(m[1]!, "hex"));
}

export type WebhookSecrets = { webhookSecret?: string; appSecret?: string; verifyToken?: string };
const secretsFromEnv = (): WebhookSecrets => {
  const e = getEnv();
  return { webhookSecret: e.WHATSAPP_WEBHOOK_SECRET, appSecret: e.WHATSAPP_APP_SECRET, verifyToken: e.WHATSAPP_VERIFY_TOKEN };
};

/** 两种验证方式一个都没配置 = 503，路由据此在读请求体之前就拒绝。 */
export const isWebhookConfigured = (s: WebhookSecrets = secretsFromEnv()) => Boolean(s.appSecret || s.webhookSecret);

/** 请求带了签名头就按 Meta 方式验签（没配应用密钥 = 503）；否则按共享密钥头验。通过返回 null。 */
export function authorizeWebhook(
  headers: Pick<Headers, "get">,
  rawBody: Uint8Array,
  secrets: WebhookSecrets = secretsFromEnv(),
): WebhookGate {
  const signature = headers.get(SIGNATURE_HEADER);
  if (signature !== null) {
    if (!secrets.appSecret) return { status: 503, error: "webhook not configured" };
    return verifySignature(rawBody, signature, secrets.appSecret) ? null : { status: 401, error: "unauthorized" };
  }
  return checkWebhookAuth(headers.get(WEBHOOK_SECRET_HEADER), secrets.webhookSecret);
}

/** Meta 配置回调地址时的 GET 握手：口令对上就把 hub.challenge 原样返回。返回 null = 拒绝。口令比较是常数时间的。 */
export function answerHandshake(params: URLSearchParams, verifyToken: string | undefined = getEnv().WHATSAPP_VERIFY_TOKEN): { status: 200; challenge: string } | { status: 503 | 403 } {
  if (!verifyToken) return { status: 503 };
  const token = params.get("hub.verify_token");
  const challenge = params.get("hub.challenge");
  if (params.get("hub.mode") !== "subscribe" || !token || !challenge || challenge.length > 200 || !timingSafeEqual(digest(token), digest(verifyToken))) return { status: 403 };
  return { status: 200, challenge };
}

/** 读请求体，最多 max 字节：超出返回 null（先看 Content-Length，没有或撒谎就边读边数），避免未验证的请求塞满内存。 */
export async function readBodyCapped(request: Request, max = MAX_BODY_BYTES): Promise<Buffer | null> {
  if (Number(request.headers.get("content-length")) > max) return null;
  const reader = request.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** 处理已通过校验的回调请求体。400 = 格式不对；200 的 updated = 对上了几条通知（找不到的消息 id 忽略，不报错）。 */
export async function applyStatusCallback(rawBody: string): Promise<{ status: 200 | 400 | 413; body: { updated?: number; error?: string } }> {
  if (rawBody.length > MAX_BODY_BYTES) return { status: 413, body: { error: "payload too large" } };
  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return { status: 400, body: { error: "invalid json" } };
  }
  let events: z.infer<typeof eventSchema>[];
  const meta = metaPayloadSchema.safeParse(json);
  if (meta.success) {
    // 不认识的状态（deleted、warning…）和只有客人消息的回调都直接忽略，回 200，免得 Meta 反复重发。
    events = meta.data.entry
      .flatMap((e) => e.changes.flatMap((c) => c.value.statuses ?? []))
      .flatMap((s) => (isProviderStatus(s.status) ? [{ messageId: s.id, status: s.status }] : []))
      .slice(0, 100);
  } else {
    const parsed = inboundStatusSchema.safeParse(json);
    if (!parsed.success) return { status: 400, body: { error: "invalid payload" } };
    events = parsed.data.events;
  }
  let updated = 0;
  for (const e of events) if (await recordProviderStatus(e.messageId, e.status)) updated++;
  return { status: 200, body: { updated } };
}
