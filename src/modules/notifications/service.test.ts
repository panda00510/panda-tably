import { eq, like } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import { db, pool } from "@/lib/db";
import { PermanentDeliveryError, type OutboundMessage, type WhatsAppAdapter } from "./adapter";
import { notificationOutbox } from "./schema";
import { anonymiseNotificationsByRecipient, backoffMs, enqueueNotification, MAX_ATTEMPTS, processDueNotifications, recordProviderStatus } from "./service";
import { logAdapter } from "./adapter";

// 测试库在各测试文件间共享：dedupe key 带随机前缀，worker 只处理自己前缀的行，清理也只删自己的行。
// 收件号码也不和别的文件共用（订座 action 的测试按 +6591234567 清理发件箱，会把这里的行一起删掉）。
const prefix = `t${Math.random().toString(36).slice(2, 8)}:`;
let n = 0;
const params = { guestName: "Alex", branchName: "Chinatown", startAt: "2099-12-18T11:00:00.000Z", timeZone: "Asia/Singapore", partySize: 2, publicCode: "0123456789abcdef01234567" };
const enqueue = (over: { locale?: string; recipient?: string; params?: typeof params } = {}) => {
  const dedupeKey = `${prefix}${++n}`;
  return enqueueNotification(
    { channel: "whatsapp", recipient: "+6590000101", template: "reservation_confirmed", locale: "en", params, dedupeKey, ...over },
    db,
  ).then(() => dedupeKey);
};
const row = async (dedupeKey: string) => (await db.select().from(notificationOutbox).where(eq(notificationOutbox.dedupeKey, dedupeKey)))[0]!;
const later = () => new Date(Date.now() + 60_000); // 比数据库的 now() 晚，保证行已到期
const okAdapter = (sent: OutboundMessage[] = []): WhatsAppAdapter => ({
  async send(m) {
    sent.push(m);
    return { providerMessageId: `msg-${m.idempotencyKey}` };
  },
});

beforeEach(async () => {
  await db.delete(notificationOutbox).where(like(notificationOutbox.dedupeKey, `${prefix}%`));
});
afterAll(async () => {
  await db.delete(notificationOutbox).where(like(notificationOutbox.dedupeKey, `${prefix}%`));
  await pool.end();
});

describe("enqueueNotification", () => {
  test("is part of the caller's transaction: rollback leaves nothing, commit keeps it", async () => {
    const rolledBack = `${prefix}rb`;
    await expect(
      db.transaction(async (tx) => {
        await enqueueNotification({ channel: "whatsapp", recipient: "+6590000101", template: "reservation_confirmed", locale: "zh", params, dedupeKey: rolledBack }, tx);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    expect(await db.select().from(notificationOutbox).where(eq(notificationOutbox.dedupeKey, rolledBack))).toHaveLength(0);

    const key = await enqueue({ locale: "zh" });
    expect(await row(key)).toMatchObject({ status: "pending", attempts: 0, locale: "zh", brandId: 1, recipient: "+6590000101" });
  });

  test("the same dedupe key is queued once", async () => {
    const key = await enqueue();
    const again = await enqueueNotification(
      { channel: "whatsapp", recipient: "+6590000101", template: "reservation_confirmed", locale: "en", params, dedupeKey: key },
      db,
    );
    expect(again).toBe(false);
    expect(await db.select().from(notificationOutbox).where(eq(notificationOutbox.dedupeKey, key))).toHaveLength(1);
  });

  test("rejects a recipient that is not E.164 (and so would never deliver)", async () => {
    await expect(enqueue({ recipient: "91234567" })).rejects.toThrow();
  });
});

describe("processDueNotifications", () => {
  test("delivers, renders the template in the reservation's locale, and records the provider message id", async () => {
    const en = await enqueue({ locale: "en" });
    const zh = await enqueue({ locale: "zh" });
    const sent: OutboundMessage[] = [];
    const result = await processDueNotifications({ adapter: okAdapter(sent), now: later(), dedupeKeyPrefix: prefix });
    expect(result).toEqual({ sent: 2, retried: 0, dead: 0 });
    expect(sent.find((m) => m.idempotencyKey === en)?.text).toContain("confirmed");
    expect(sent.find((m) => m.idempotencyKey === zh)?.text).toContain("订座已确认");
    expect(await row(en)).toMatchObject({ status: "sent", attempts: 1, providerMessageId: `msg-${en}`, lastError: null });
    expect((await row(en)).sentAt).toBeInstanceOf(Date);
    // 已发送的不会再被拿到
    expect(await processDueNotifications({ adapter: okAdapter(sent), now: later(), dedupeKeyPrefix: prefix })).toEqual({ sent: 0, retried: 0, dead: 0 });
  });

  test("a failure backs off exponentially, is not retried before it is due, and dies after MAX_ATTEMPTS", async () => {
    const key = await enqueue();
    const failing: WhatsAppAdapter = { send: async () => Promise.reject(new Error("provider 503")) };
    let now = later();

    for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt++) {
      expect(await processDueNotifications({ adapter: failing, now, dedupeKeyPrefix: prefix })).toEqual({ sent: 0, retried: 1, dead: 0 });
      const r = await row(key);
      expect(r).toMatchObject({ status: "pending", attempts: attempt, lastError: "provider 503" });
      expect(r.nextAttemptAt.getTime()).toBe(now.getTime() + backoffMs(attempt));
      // 还没到点：不处理
      expect(await processDueNotifications({ adapter: failing, now: new Date(now.getTime() + backoffMs(attempt) - 1), dedupeKeyPrefix: prefix })).toEqual({ sent: 0, retried: 0, dead: 0 });
      now = new Date(now.getTime() + backoffMs(attempt));
    }
    expect(await processDueNotifications({ adapter: failing, now, dedupeKeyPrefix: prefix })).toEqual({ sent: 0, retried: 0, dead: 1 });
    expect(await row(key)).toMatchObject({ status: "dead", attempts: MAX_ATTEMPTS });
    // dead 不会再被拿到
    expect(await processDueNotifications({ adapter: failing, now: new Date(now.getTime() + 24 * 3_600_000), dedupeKeyPrefix: prefix })).toEqual({ sent: 0, retried: 0, dead: 0 });
  });

  test("a permanent failure goes straight to dead; a later success after a retry clears the error", async () => {
    const perm = await enqueue();
    await processDueNotifications({ adapter: { send: async () => Promise.reject(new PermanentDeliveryError("no WhatsApp account")) }, now: later(), dedupeKeyPrefix: prefix });
    expect(await row(perm)).toMatchObject({ status: "dead", attempts: 1, lastError: "no WhatsApp account" });

    const flaky = await enqueue();
    let calls = 0;
    const adapter: WhatsAppAdapter = {
      async send(m) {
        if (++calls === 1) throw new Error("timeout");
        return { providerMessageId: `ok-${m.idempotencyKey}` };
      },
    };
    const now = later();
    await processDueNotifications({ adapter, now, dedupeKeyPrefix: prefix });
    await processDueNotifications({ adapter, now: new Date(now.getTime() + backoffMs(1)), dedupeKeyPrefix: prefix });
    expect(await row(flaky)).toMatchObject({ status: "sent", attempts: 2, lastError: null });
  });

  test("an adapter that hangs is cut off by the send timeout and retried", async () => {
    const key = await enqueue();
    const hanging: WhatsAppAdapter = { send: () => new Promise(() => {}) };
    expect(await processDueNotifications({ adapter: hanging, now: later(), dedupeKeyPrefix: prefix, sendTimeoutMs: 50 })).toEqual({ sent: 0, retried: 1, dead: 0 });
    expect((await row(key)).lastError).toMatch(/timed out/);
  });

  test("several workers running at once never deliver the same row twice (claim with FOR UPDATE SKIP LOCKED)", async () => {
    // 各发给不同的人：同一收件人的要排队（见下面的顺序用例），这里要的是多条可同时领取的。
    const keys = await Promise.all(Array.from({ length: 12 }, (_, i) => enqueue({ recipient: `+65900011${String(i).padStart(2, "0")}` })));
    const sent: string[] = [];
    const slow: WhatsAppAdapter = {
      async send(m) {
        await new Promise((r) => setTimeout(r, 40)); // 让几个 worker 充分重叠
        sent.push(m.idempotencyKey);
        return { providerMessageId: `p-${m.idempotencyKey}` };
      },
    };
    const now = later();
    const results = await Promise.all(Array.from({ length: 4 }, () => processDueNotifications({ adapter: slow, now, limit: 5, dedupeKeyPrefix: prefix })));

    expect(sent).toHaveLength(12); // 没有重复投递……
    expect(new Set(sent)).toEqual(new Set(keys)); // ……也没有漏
    expect(results.reduce((a, r) => a + r.sent, 0)).toBe(12);
    expect(results.filter((r) => r.sent > 0).length).toBeGreaterThan(1); // 确实是多个 worker 分着做的
    for (const k of keys) expect((await row(k)).attempts).toBe(1);
  });

  test("one recipient gets messages in queue order: nothing overtakes one that is backing off; others are not held up", async () => {
    const first = await enqueue({ recipient: "+6590001201" });
    const second = await enqueue({ recipient: "+6590001201" });
    const other = await enqueue({ recipient: "+6590001202" });
    const sent: string[] = [];
    let failing = true;
    const adapter: WhatsAppAdapter = {
      async send(m) {
        if (failing && m.idempotencyKey === first) throw new Error("provider 503");
        sent.push(m.idempotencyKey);
        return { providerMessageId: `q-${m.idempotencyKey}` };
      },
    };
    const now = later();
    expect(await processDueNotifications({ adapter, now, dedupeKeyPrefix: prefix })).toEqual({ sent: 1, retried: 1, dead: 0 });
    // 第一条还在退避：第二条早已到期也不发。
    expect(await processDueNotifications({ adapter, now: new Date(now.getTime() + 1), dedupeKeyPrefix: prefix })).toEqual({ sent: 0, retried: 0, dead: 0 });
    expect(sent).toEqual([other]);
    failing = false;
    await processDueNotifications({ adapter, now: new Date(now.getTime() + backoffMs(1)), dedupeKeyPrefix: prefix });
    expect(sent).toEqual([other, first, second]);
  });

  test("once the earlier message is dead, the later one goes out", async () => {
    const first = await enqueue({ recipient: "+6590001301" });
    const second = await enqueue({ recipient: "+6590001301" });
    const adapter: WhatsAppAdapter = {
      async send(m) {
        if (m.idempotencyKey === first) throw new PermanentDeliveryError("rejected");
        return { providerMessageId: `d-${m.idempotencyKey}` };
      },
    };
    expect(await processDueNotifications({ adapter, now: later(), dedupeKeyPrefix: prefix })).toEqual({ sent: 1, retried: 0, dead: 1 });
    expect(await row(second)).toMatchObject({ status: "sent" });
  });

  test("concurrent workers keep each recipient's order and never deliver twice", async () => {
    const queues: Record<string, string[]> = { "+6590001401": [], "+6590001402": [], "+6590001403": [] };
    for (let i = 0; i < 4; i++) for (const [recipient, keys] of Object.entries(queues)) keys.push(await enqueue({ recipient }));
    const sent: { to: string; key: string }[] = [];
    const slow: WhatsAppAdapter = {
      async send(m) {
        // 越靠前的发得越慢：后一条一旦被提前领走，就会抢在前面送达。
        const position = queues[m.to]!.indexOf(m.idempotencyKey);
        await new Promise((r) => setTimeout(r, 40 - position * 10));
        sent.push({ to: m.to, key: m.idempotencyKey });
        return { providerMessageId: `c-${m.idempotencyKey}` };
      },
    };
    const now = later();
    // 队头都在发送中时，别的 worker 这一轮会空手退出；多跑几轮直到发完。
    for (let round = 0; round < 12 && sent.length < 12; round++) {
      await Promise.all(Array.from({ length: 4 }, () => processDueNotifications({ adapter: slow, now, dedupeKeyPrefix: prefix })));
    }
    expect(sent).toHaveLength(12);
    for (const [recipient, keys] of Object.entries(queues)) expect(sent.filter((s) => s.to === recipient).map((s) => s.key)).toEqual(keys);
  });

  /** 发送时停住，等测试放行。 */
  function gate() {
    let entered!: () => void, release!: (ok: boolean) => void;
    const sending = new Promise<void>((r) => (entered = r));
    const outcome = new Promise<boolean>((r) => (release = r));
    const adapter: WhatsAppAdapter = {
      async send() {
        entered();
        if (await outcome) return { providerMessageId: "slow-worker" };
        throw new Error("provider 503 for +6590000101");
      },
    };
    return { adapter, sending, release };
  }

  test("a slow provider holds no database connection or row lock while sending", async () => {
    const key = await enqueue();
    const slow = gate();
    const running = processDueNotifications({ adapter: slow.adapter, now: later(), dedupeKeyPrefix: prefix });
    await slow.sending;
    expect(pool.totalCount - pool.idleCount).toBe(0);
    await db.transaction(async (tx) => {
      // 行没被锁着：nowait 立刻拿得到。
      expect(await tx.select().from(notificationOutbox).where(eq(notificationOutbox.dedupeKey, key)).for("update", { noWait: true })).toHaveLength(1);
    });
    slow.release(true);
    expect(await running).toEqual({ sent: 1, retried: 0, dead: 0 });
  });

  test("a worker that dies mid-send: the row is picked up again after the lease, not before; the late result does not overwrite", async () => {
    const key = await enqueue();
    const stuck = gate();
    const now = later();
    const first = processDueNotifications({ adapter: stuck.adapter, now, dedupeKeyPrefix: prefix });
    await stuck.sending;
    const sent: OutboundMessage[] = [];
    // 租约内（含「刚到发送超时」）别的 worker 拿不到。
    expect(await processDueNotifications({ adapter: okAdapter(sent), now: new Date(now.getTime() + 20_000), dedupeKeyPrefix: prefix })).toEqual({ sent: 0, retried: 0, dead: 0 });
    const after = new Date((await row(key)).nextAttemptAt.getTime() + 1);
    expect(await processDueNotifications({ adapter: okAdapter(sent), now: after, dedupeKeyPrefix: prefix })).toEqual({ sent: 1, retried: 0, dead: 0 });
    expect(sent).toHaveLength(1);
    stuck.release(false);
    await first;
    expect(await row(key)).toMatchObject({ status: "sent", providerMessageId: `msg-${key}`, lastError: null });
  });

  // 进程被杀、或发出去了但结果写不进库：这一次也要算数，否则同一条消息永远重发。这里用写不进库的渠道消息 id 模拟「回写之前就断了」。
  test("发出去却一直没记下结果的通知：领取时就记次数，满 MAX_ATTEMPTS 次后进 dead，不再发，后面的放行", async () => {
    const key = await enqueue({ recipient: "+6590001501" });
    const next = await enqueue({ recipient: "+6590001501" });
    let sends = 0;
    const lost: WhatsAppAdapter = {
      async send() {
        sends++;
        return { providerMessageId: "cannot\u0000be-stored" };
      },
    };
    let now = later();
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      await expect(processDueNotifications({ adapter: lost, now, dedupeKeyPrefix: prefix })).rejects.toThrow();
      expect(await row(key)).toMatchObject({ status: "pending", attempts: attempt });
      now = new Date((await row(key)).nextAttemptAt.getTime() + 1);
    }
    const sent: OutboundMessage[] = [];
    expect(await processDueNotifications({ adapter: okAdapter(sent), now, dedupeKeyPrefix: prefix })).toEqual({ sent: 1, retried: 0, dead: 1 });
    expect(sends).toBe(MAX_ATTEMPTS);
    expect(sent.map((m) => m.idempotencyKey)).toEqual([next]);
    expect(await row(key)).toMatchObject({ status: "dead", attempts: MAX_ATTEMPTS, lastError: expect.stringContaining("may have been delivered") });
  });

  test("anonymised while being sent: a failure does not bring the row back", async () => {
    const key = await enqueue({ recipient: "+6590000909" });
    const slow = gate();
    const running = processDueNotifications({ adapter: slow.adapter, now: later(), dedupeKeyPrefix: prefix });
    await slow.sending;
    await anonymiseNotificationsByRecipient(db, "+6590000909", "anon:1");
    slow.release(false);
    await running;
    expect(await row(key)).toMatchObject({ status: "dead", recipient: "anon:1", lastError: "recipient anonymised before delivery" });
  });

  // M21：一批里前面的发送一慢，退避时间不能被吃掉；停机信号来了不再领新的。
  test("the backoff is counted from the failure, not from when the batch started", async () => {
    const key = await enqueue();
    let failedAt = 0;
    const slowFail: WhatsAppAdapter = {
      async send() {
        await new Promise((r) => setTimeout(r, 400));
        failedAt = Date.now();
        throw new Error("provider down");
      },
    };
    await processDueNotifications({ adapter: slowFail, dedupeKeyPrefix: prefix, limit: 1 });
    expect((await row(key)).nextAttemptAt.getTime()).toBeGreaterThanOrEqual(failedAt + backoffMs(1));
  });

  test("after an abort signal the message being sent finishes and no new one is claimed", async () => {
    const first = await enqueue({ recipient: "+6590000102" });
    const second = await enqueue({ recipient: "+6590000103" });
    const stop = new AbortController();
    const sent: OutboundMessage[] = [];
    const adapter: WhatsAppAdapter = {
      async send(m) {
        stop.abort();
        return okAdapter(sent).send(m);
      },
    };
    expect(await processDueNotifications({ adapter, dedupeKeyPrefix: prefix, signal: stop.signal })).toEqual({ sent: 1, retried: 0, dead: 0 });
    expect((await row(first)).status).toBe("sent");
    expect(await row(second)).toMatchObject({ status: "pending", attempts: 0 });
  });

  // M23：停了很久再启动，订座时间已经过了的通知不补发；过了 15 分钟才算（临时来电订的座，发送时刚开始的照发）。
  test("a notification for a booking that started more than 15 minutes ago is dropped with a reason and unblocks the next one", async () => {
    const at = (startAt: string) => ({ params: { ...params, startAt } });
    const stale = await enqueue(at("2099-12-18T11:44:00.000Z"));
    const justStarted = await enqueue(at("2099-12-18T11:46:00.000Z"));
    const sent: OutboundMessage[] = [];
    const result = await processDueNotifications({ adapter: okAdapter(sent), now: new Date("2099-12-18T12:00:00.000Z"), dedupeKeyPrefix: prefix });
    expect(result).toEqual({ sent: 1, retried: 0, dead: 1 });
    expect(sent.map((m) => m.idempotencyKey)).toEqual([justStarted]);
    expect(await row(stale)).toMatchObject({ status: "dead", attempts: 0, lastError: expect.stringContaining("expired") });
  });

  test("the default log adapter is a no-op that does not print the phone number or the message body", async () => {
    const spy = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      const key = await enqueue();
      expect(await processDueNotifications({ adapter: logAdapter, now: later(), dedupeKeyPrefix: prefix })).toEqual({ sent: 1, retried: 0, dead: 0 });
      const printed = spy.mock.calls.flat().join(" ");
      expect(printed).toContain("***0101");
      expect(printed).not.toContain("+6590000101");
      expect(printed).not.toContain("Alex");
      expect((await row(key)).providerMessageId).toMatch(/^log-/);
    } finally {
      spy.mockRestore();
    }
  });
});

// WhatsApp 的消息编号（wamid）是 base64，解开能看到收件人号码：匿名化后不能原样留着，晚到的回执又得对得上。
test("匿名化后不留原消息编号（里面带着号码），晚到的回执照样记得上", async () => {
  const wamid = `wamid.${Buffer.from(`6590001777:${prefix}`).toString("base64")}`;
  const key = await enqueue({ recipient: "+6590001777" });
  await processDueNotifications({ adapter: { send: async () => ({ providerMessageId: wamid }) }, now: later(), dedupeKeyPrefix: prefix });
  await anonymiseNotificationsByRecipient(db, "+6590001777", "anon:1777");
  expect((await row(key)).providerMessageId).not.toContain(wamid.slice("wamid.".length));
  expect(await recordProviderStatus(wamid, "delivered")).toBe(true);
  expect(await row(key)).toMatchObject({ recipient: "anon:1777", status: "sent", providerStatus: "delivered" });
});

describe("recordProviderStatus", () => {
  test("records the callback status against the delivered message; unknown ids are reported as not found", async () => {
    const key = await enqueue();
    await processDueNotifications({ adapter: okAdapter(), now: later(), dedupeKeyPrefix: prefix });
    expect(await recordProviderStatus(`msg-${key}`, "delivered")).toBe(true);
    expect((await row(key)).providerStatus).toBe("delivered");
    expect(await recordProviderStatus(`msg-${key}`, "read")).toBe(true);
    expect((await row(key)).providerStatus).toBe("read");
    // 晚到的旧状态：找得到这条通知（回 true），但状态不后退。
    for (const late of ["delivered", "sent", "failed"] as const) expect(await recordProviderStatus(`msg-${key}`, late)).toBe(true);
    expect((await row(key)).providerStatus).toBe("read");
    expect(await recordProviderStatus("nope", "read")).toBe(false);
  });

  test("failed replaces sent, and a delivery receipt replaces failed", async () => {
    const key = await enqueue();
    await processDueNotifications({ adapter: okAdapter(), now: later(), dedupeKeyPrefix: prefix });
    for (const [status, stored] of [["sent", "sent"], ["failed", "failed"], ["sent", "failed"], ["delivered", "delivered"], ["failed", "delivered"]] as const) {
      await recordProviderStatus(`msg-${key}`, status);
      expect((await row(key)).providerStatus).toBe(stored);
    }
  });
});

describe("backoffMs", () => {
  test("doubles from one minute and is capped at one hour", () => {
    expect([1, 2, 3, 4].map(backoffMs)).toEqual([60_000, 120_000, 240_000, 480_000]);
    expect(backoffMs(20)).toBe(3_600_000);
  });
});
