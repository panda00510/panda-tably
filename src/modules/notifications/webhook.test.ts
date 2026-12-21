import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, test } from "vitest";
import { db, pool } from "@/lib/db";
import { notificationOutbox } from "./schema";
import { enqueueNotification } from "./service";
import { answerHandshake, applyStatusCallback, authorizeWebhook, checkWebhookAuth, readBodyCapped, verifySignature } from "./webhook";

const SECRET = "a-test-secret-of-sufficient-length";
const dedupeKey = `wh${Math.random().toString(36).slice(2, 8)}`;
// 别的测试文件的清理会按收件人号码整行删 outbox（订座页 / 创建预订测试用 +6591234567），
// 这里必须用只有本文件使用的号码，否则并行跑全量时这行会被别人删掉（曾因此偶发 `updated: 0`）。
const OWN_PHONE = "+6590000202";
const APP_SECRET = "0123456789abcdef0123456789abcdef";
const sign = (body: string, secret = APP_SECRET) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

afterAll(async () => {
  await db.delete(notificationOutbox).where(eq(notificationOutbox.dedupeKey, dedupeKey));
  await pool.end();
});

describe("checkWebhookAuth", () => {
  test("no secret configured (or too short to be a secret) = 503, even if the caller sends something", () => {
    expect(checkWebhookAuth("anything", undefined)).toEqual({ status: 503, error: "webhook not configured" });
    expect(checkWebhookAuth("anything", "")).toMatchObject({ status: 503 });
    expect(checkWebhookAuth("short", "short")).toMatchObject({ status: 503 });
  });

  test("missing or wrong secret = 401; the right one passes", () => {
    expect(checkWebhookAuth(null, SECRET)).toMatchObject({ status: 401 });
    expect(checkWebhookAuth("", SECRET)).toMatchObject({ status: 401 });
    expect(checkWebhookAuth(SECRET + "x", SECRET)).toMatchObject({ status: 401 });
    expect(checkWebhookAuth("b-test-secret-of-sufficient-length", SECRET)).toMatchObject({ status: 401 });
    expect(checkWebhookAuth(SECRET, SECRET)).toBeNull();
  });

  test("reads the secret from the server-side env var by default", () => {
    const saved = process.env.WHATSAPP_WEBHOOK_SECRET;
    try {
      delete process.env.WHATSAPP_WEBHOOK_SECRET;
      expect(checkWebhookAuth(SECRET)).toMatchObject({ status: 503 });
      process.env.WHATSAPP_WEBHOOK_SECRET = SECRET;
      expect(checkWebhookAuth(SECRET)).toBeNull();
    } finally {
      if (saved === undefined) delete process.env.WHATSAPP_WEBHOOK_SECRET;
      else process.env.WHATSAPP_WEBHOOK_SECRET = saved;
    }
  });
});

describe("verifySignature / authorizeWebhook (Meta X-Hub-Signature-256)", () => {
  const body = JSON.stringify({ object: "whatsapp_business_account", entry: [] });
  const raw = Buffer.from(body);
  const headers = (h: Record<string, string>) => new Headers(h);

  test("accepts the HMAC of the exact raw bytes, rejects anything else", () => {
    expect(verifySignature(raw, sign(body), APP_SECRET)).toBe(true);
    expect(verifySignature(raw, sign(body).toUpperCase().replace("SHA256=", "sha256="), APP_SECRET)).toBe(true); // 十六进制大小写不敏感
    expect(verifySignature(raw, sign(body, "another-secret-another-secret"), APP_SECRET)).toBe(false);
    expect(verifySignature(Buffer.from(body + " "), sign(body), APP_SECRET)).toBe(false); // 多一个字节就不对
    expect(verifySignature(raw, null, APP_SECRET)).toBe(false);
    expect(verifySignature(raw, "", APP_SECRET)).toBe(false);
    expect(verifySignature(raw, "sha256=abc", APP_SECRET)).toBe(false); // 长度不对不能让 timingSafeEqual 抛错
    expect(verifySignature(raw, sign(body).replace("sha256=", "sha1="), APP_SECRET)).toBe(false);
    expect(verifySignature(raw, sign(body) + "00", APP_SECRET)).toBe(false);
  });

  test("a signature header is checked with the app secret, never with the shared secret", () => {
    const secrets = { appSecret: APP_SECRET, webhookSecret: SECRET };
    expect(authorizeWebhook(headers({ "x-hub-signature-256": sign(body) }), raw, secrets)).toBeNull();
    expect(authorizeWebhook(headers({ "x-hub-signature-256": sign(body, "wrong-wrong-wrong-wrong") }), raw, secrets)).toMatchObject({ status: 401 });
    // 带了签名头又带正确的共享密钥：签名不对就是不对，不能退回去用共享密钥放行
    expect(authorizeWebhook(headers({ "x-hub-signature-256": "sha256=" + "0".repeat(64), "x-webhook-secret": SECRET }), raw, secrets)).toMatchObject({ status: 401 });
    expect(authorizeWebhook(headers({ "x-hub-signature-256": sign(body) }), raw, { webhookSecret: SECRET })).toMatchObject({ status: 503 });
  });

  test("without a signature header the shared secret path is used", () => {
    expect(authorizeWebhook(headers({ "x-webhook-secret": SECRET }), raw, { webhookSecret: SECRET })).toBeNull();
    expect(authorizeWebhook(headers({}), raw, { webhookSecret: SECRET, appSecret: APP_SECRET })).toMatchObject({ status: 401 });
    expect(authorizeWebhook(headers({ "x-webhook-secret": SECRET }), raw, {})).toMatchObject({ status: 503 });
  });
});

describe("answerHandshake (Meta GET verification)", () => {
  const q = (o: Record<string, string>) => new URLSearchParams(o);
  const TOKEN = "verify-token-of-sufficient-length";

  test("echoes the challenge only for subscribe + matching token", () => {
    expect(answerHandshake(q({ "hub.mode": "subscribe", "hub.verify_token": TOKEN, "hub.challenge": "1158201444" }), TOKEN)).toEqual({ status: 200, challenge: "1158201444" });
    expect(answerHandshake(q({ "hub.mode": "subscribe", "hub.verify_token": "nope", "hub.challenge": "1" }), TOKEN)).toEqual({ status: 403 });
    expect(answerHandshake(q({ "hub.mode": "unsubscribe", "hub.verify_token": TOKEN, "hub.challenge": "1" }), TOKEN)).toEqual({ status: 403 });
    expect(answerHandshake(q({ "hub.mode": "subscribe", "hub.verify_token": TOKEN }), TOKEN)).toEqual({ status: 403 });
    expect(answerHandshake(q({ "hub.mode": "subscribe", "hub.verify_token": TOKEN, "hub.challenge": "x".repeat(201) }), TOKEN)).toEqual({ status: 403 });
  });

  test("no verify token configured = 503", () => {
    expect(answerHandshake(q({ "hub.mode": "subscribe", "hub.verify_token": "", "hub.challenge": "1" }), undefined)).toEqual({ status: 503 });
  });
});

describe("readBodyCapped", () => {
  const post = (body: string, headers: Record<string, string> = {}) => new Request("http://localhost/x", { method: "POST", body, headers });

  test("reads small bodies, refuses bodies over the cap (declared or streamed)", async () => {
    expect((await readBodyCapped(post("hello"), 10))?.toString()).toBe("hello");
    expect(await readBodyCapped(post("x".repeat(11)), 10)).toBeNull();
    const liar = post("x".repeat(50), { "content-length": "3" }); // 撒谎的 Content-Length 也拦得住
    expect(await readBodyCapped(liar, 10)).toBeNull();
    expect((await readBodyCapped(new Request("http://localhost/x", { method: "POST" }), 10))?.length).toBe(0);
  });
});

describe("applyStatusCallback", () => {
  test("bad bodies are 400 / 413 and touch nothing", async () => {
    expect((await applyStatusCallback("not json")).status).toBe(400);
    expect((await applyStatusCallback("{}")).status).toBe(400);
    expect((await applyStatusCallback(JSON.stringify({ events: [] }))).status).toBe(400);
    expect((await applyStatusCallback(JSON.stringify({ events: [{ messageId: "m", status: "exploded" }] }))).status).toBe(400);
    expect((await applyStatusCallback(" ".repeat(70_000))).status).toBe(413);
  });

  test("updates the matching notifications and ignores unknown message ids", async () => {
    await enqueueNotification(
      {
        channel: "whatsapp",
        recipient: OWN_PHONE,
        template: "reservation_confirmed",
        locale: "en",
        params: { guestName: "A", branchName: "B", startAt: "2026-12-18T11:00:00.000Z", timeZone: "Asia/Singapore", partySize: 2, publicCode: "0123456789abcdef01234567" },
        dedupeKey,
      },
      db,
    );
    await db.update(notificationOutbox).set({ status: "sent", providerMessageId: `${dedupeKey}-m1` }).where(eq(notificationOutbox.dedupeKey, dedupeKey));

    const res = await applyStatusCallback(
      JSON.stringify({ events: [{ messageId: `${dedupeKey}-m1`, status: "delivered" }, { messageId: "unknown-message", status: "read" }] }),
    );
    expect(res).toEqual({ status: 200, body: { updated: 1 } });
    expect((await db.select().from(notificationOutbox).where(eq(notificationOutbox.dedupeKey, dedupeKey)))[0]?.providerStatus).toBe("delivered");
  });

  test("understands Meta's payload shape: statuses are applied, unknown statuses and customer messages are ignored with a 200", async () => {
    const meta = (value: object) => JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "1", changes: [{ field: "messages", value }] }] });
    const ok = await applyStatusCallback(
      meta({ messaging_product: "whatsapp", statuses: [{ id: `${dedupeKey}-m1`, status: "read", timestamp: "1" }, { id: `${dedupeKey}-m1`, status: "deleted" }, { id: "other", status: "sent" }] }),
    );
    expect(ok).toEqual({ status: 200, body: { updated: 1 } });
    expect((await db.select().from(notificationOutbox).where(eq(notificationOutbox.dedupeKey, dedupeKey)))[0]?.providerStatus).toBe("read");
    expect(await applyStatusCallback(meta({ messaging_product: "whatsapp", messages: [{ from: "659", id: "wamid.x", type: "text" }] }))).toEqual({ status: 200, body: { updated: 0 } });
  });
});
