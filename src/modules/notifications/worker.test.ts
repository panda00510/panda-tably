import { like } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import { db, pool } from "@/lib/db";
import { PermanentDeliveryError, type OutboundMessage, type WhatsAppAdapter } from "./adapter";
import { notificationOutbox } from "./schema";
import { enqueueNotification, processDueNotifications } from "./service";
import { TEMPLATE_NAMES } from "./templates";
import { runWorker, selectAdapter, TEMPLATE_ENV_KEYS } from "./worker";
import { logAdapter } from "./adapter";

// 只处理本文件自己的行（dedupe_key 前缀）：runWorker 默认处理全部到期行，和别的测试文件并行跑时会抢到它们的行。
const prefix = `wk${Math.random().toString(36).slice(2, 8)}:`;
const PHONE = "+6590000303"; // 只有本文件使用的号码
let n = 0;
const params = { guestName: "A", branchName: "B", startAt: "2026-12-18T11:00:00.000Z", timeZone: "Asia/Singapore", partySize: 2, publicCode: "0123456789abcdef01234567" };
const enqueue = async (recipient = PHONE) => {
  const dedupeKey = `${prefix}${++n}`;
  await enqueueNotification({ channel: "whatsapp", recipient, template: "reservation_confirmed", locale: "en", params, dedupeKey }, db);
  return dedupeKey;
};
const mine = () => db.select().from(notificationOutbox).where(like(notificationOutbox.dedupeKey, `${prefix}%`));
const scoped: typeof processDueNotifications = (o) => processDueNotifications({ ...o, dedupeKeyPrefix: prefix, now: new Date(Date.now() + 60_000) });
const quiet = { info: () => {}, error: () => {} };
const until = async (cond: () => boolean | Promise<boolean>, ms = 5_000) => {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 20));
  }
};

beforeEach(async () => {
  await db.delete(notificationOutbox).where(like(notificationOutbox.dedupeKey, `${prefix}%`));
});
afterAll(async () => {
  await db.delete(notificationOutbox).where(like(notificationOutbox.dedupeKey, `${prefix}%`));
  await pool.end();
});

describe("runWorker", () => {
  test("drains a backlog bigger than one batch without sleeping between full batches", async () => {
    for (let i = 0; i < 7; i++) await enqueue();
    const sent: OutboundMessage[] = [];
    const adapter: WhatsAppAdapter = { send: async (m) => (sent.push(m), { providerMessageId: `m-${m.idempotencyKey}` }) };
    const stop = new AbortController();
    // 间隔设成 30 秒：如果满批后还去睡，下面 5 秒内就排不空。
    const running = runWorker({ adapter, signal: stop.signal, intervalMs: 30_000, batchSize: 3, processBatch: scoped, log: quiet });
    await until(async () => (await mine()).every((r) => r.status === "sent"));
    stop.abort();
    await running;
    expect(sent).toHaveLength(7);
    expect(new Set(sent.map((m) => m.idempotencyKey)).size).toBe(7); // 每条恰好一次
  });

  test("stops promptly when aborted while waiting, and does not start another batch", async () => {
    let calls = 0;
    let beats = 0; // onBatch（心跳）：成功的批次才算
    const stop = new AbortController();
    const running = runWorker({ adapter: logAdapter, signal: stop.signal, intervalMs: 60_000, processBatch: async () => (calls++, { sent: 0, retried: 0, dead: 0 }), log: quiet, onBatch: () => beats++ });
    await until(() => calls === 1);
    const t0 = Date.now();
    stop.abort();
    await running;
    expect(Date.now() - t0).toBeLessThan(1_000);
    expect(calls).toBe(1);
    expect(beats).toBe(1);
  });

  test("an already-aborted signal never touches the database", async () => {
    const stop = new AbortController();
    stop.abort();
    let calls = 0;
    await runWorker({ adapter: logAdapter, signal: stop.signal, processBatch: async () => (calls++, { sent: 0, retried: 0, dead: 0 }), log: quiet });
    expect(calls).toBe(0);
  });

  test("a batch that throws (database down) is logged and retried, the process keeps going", async () => {
    const key = await enqueue();
    const errors: string[] = [];
    let first = true;
    const flaky: typeof processDueNotifications = async (o) => {
      if (first) {
        first = false;
        throw new Error("connect ECONNREFUSED");
      }
      return scoped(o);
    };
    const stop = new AbortController();
    const running = runWorker({ adapter: logAdapter, signal: stop.signal, intervalMs: 500, processBatch: flaky, log: { info: () => {}, error: (m: string) => void errors.push(m) } });
    await until(async () => (await mine()).find((r) => r.dedupeKey === key)?.status === "sent", 8_000);
    stop.abort();
    await running;
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain("ECONNREFUSED");
  });

  test("a failing adapter backs off through the outbox (one attempt, not a hot loop) and a permanent failure goes dead", async () => {
    const flaky = await enqueue();
    const rejected = await enqueue("+6590000304"); // 另一个收件人：同一个人的后一条要等前一条发完（D42）
    let calls = 0;
    const adapter: WhatsAppAdapter = {
      send: async (m) => {
        calls++;
        throw m.idempotencyKey === rejected ? new PermanentDeliveryError("no WhatsApp account") : new Error("boom");
      },
    };
    const stop = new AbortController();
    const running = runWorker({ adapter, signal: stop.signal, intervalMs: 50, processBatch: scoped, log: quiet });
    await until(async () => (await mine()).every((r) => r.attempts === 1));
    await new Promise((r) => setTimeout(r, 300)); // 退避时间（1 分钟）没到：这段时间里不会再发
    stop.abort();
    await running;
    expect(calls).toBe(2);
    const rows = Object.fromEntries((await mine()).map((r) => [r.dedupeKey, r]));
    expect(rows[flaky]).toMatchObject({ status: "pending", attempts: 1, lastError: "boom" });
    expect(rows[rejected]).toMatchObject({ status: "dead", attempts: 1 });
  });
});

describe("selectAdapter", () => {
  const base = { WHATSAPP_API_VERSION: "v27.0", WHATSAPP_LANGUAGE_EN: "en", WHATSAPP_LANGUAGE_ZH: "zh_CN" };
  const creds = { ...base, WHATSAPP_ACCESS_TOKEN: "t", WHATSAPP_PHONE_NUMBER_ID: "1" };
  test("log transport unless both send credentials are configured", () => {
    expect(selectAdapter(base)).toMatchObject({ kind: "log", adapter: logAdapter, unsendable: [...TEMPLATE_NAMES] });
    expect(selectAdapter({ ...base, WHATSAPP_ACCESS_TOKEN: "t" }).kind).toBe("log");
    expect(selectAdapter(creds).kind).toBe("whatsapp-cloud");
  });

  test("lists the notification types that have no template name configured (they are only logged, never sent as text)", () => {
    expect(selectAdapter(creds).unsendable).toEqual([...TEMPLATE_NAMES]);
    expect(selectAdapter({ ...creds, WHATSAPP_TEMPLATE_RESERVATION_CONFIRMED: "tably_confirmed" }).unsendable).toEqual(["reservation_rescheduled", "reservation_cancelled"]);
    const all = Object.fromEntries(TEMPLATE_NAMES.map((t) => [TEMPLATE_ENV_KEYS[t], `tably_${t}`]));
    expect(selectAdapter({ ...creds, ...all }).unsendable).toEqual([]);
  });

  test("the configured template names reach the Graph API request", async () => {
    // 先替换 fetch 再建适配器（适配器在创建时取默认的 fetch）：这个测试绝不能碰真实的 Graph API。
    let body: { template: { name: string; language: { code: string } } } | undefined;
    vi.stubGlobal("fetch", async (_u: unknown, init: RequestInit) => ((body = JSON.parse(init.body as string)), new Response(JSON.stringify({ messages: [{ id: "wamid.1" }] }))));
    try {
      const { adapter } = selectAdapter({ ...creds, WHATSAPP_LANGUAGE_ZH: "zh_HK", WHATSAPP_TEMPLATE_RESERVATION_CANCELLED: "tably_cancelled" });
      await adapter.send({ to: PHONE, text: "x", template: "reservation_cancelled", locale: "zh", bodyParams: ["a", "b", "c"], idempotencyKey: "k" });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(body?.template).toMatchObject({ name: "tably_cancelled", language: { code: "zh_HK" } });
  });
});
