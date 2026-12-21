import { createHmac } from "node:crypto";
import { afterAll, afterEach, describe, expect, test, vi } from "vitest";
import { pool } from "@/lib/db";
import { GET, POST } from "./route";

const SECRET = "a-test-secret-of-sufficient-length";
const call = (headers: Record<string, string> = {}, body: unknown = { events: [{ messageId: "nobody", status: "read" }] }) =>
  POST(new Request("http://localhost/api/notifications/whatsapp/status", { method: "POST", headers, body: JSON.stringify(body) }));

afterEach(() => vi.unstubAllEnvs());
afterAll(() => pool.end());

describe("POST /api/notifications/whatsapp/status", () => {
  test("503 when the secret env var is not set, whatever the caller sends", async () => {
    vi.stubEnv("WHATSAPP_WEBHOOK_SECRET", "");
    expect((await call({ "x-webhook-secret": SECRET })).status).toBe(503);
  });

  test("401 without or with a wrong secret; the response never echoes the secret", async () => {
    vi.stubEnv("WHATSAPP_WEBHOOK_SECRET", SECRET);
    expect((await call()).status).toBe(401);
    const wrong = await call({ "x-webhook-secret": "wrong-wrong-wrong-wrong" });
    expect(wrong.status).toBe(401);
    expect(await wrong.text()).not.toContain(SECRET);
  });

  test("200 with the right secret; 400 for a malformed payload", async () => {
    vi.stubEnv("WHATSAPP_WEBHOOK_SECRET", SECRET);
    const ok = await call({ "x-webhook-secret": SECRET });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ updated: 0 });
    expect((await call({ "x-webhook-secret": SECRET }, { nope: true })).status).toBe(400);
  });
});

describe("POST with a Meta signature", () => {
  const APP_SECRET = "0123456789abcdef0123456789abcdef";
  const body = JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: "1", changes: [{ field: "messages", value: { statuses: [{ id: "nobody", status: "read" }] } }] }] });
  const send = (signature: string | null, text = body) =>
    POST(new Request("http://localhost/api/notifications/whatsapp/status", { method: "POST", headers: signature ? { "x-hub-signature-256": signature } : {}, body: text }));
  const sign = (text: string) => `sha256=${createHmac("sha256", APP_SECRET).update(text).digest("hex")}`;

  test("503 when no app secret is configured", async () => {
    vi.stubEnv("WHATSAPP_APP_SECRET", "");
    expect((await send(sign(body))).status).toBe(503);
  });

  test("200 for a valid signature, 401 for a forged or tampered one, 413 for an oversized body", async () => {
    vi.stubEnv("WHATSAPP_APP_SECRET", APP_SECRET);
    vi.stubEnv("WHATSAPP_WEBHOOK_SECRET", "a-test-secret-of-sufficient-length");
    expect((await send(sign(body))).status).toBe(200);
    expect((await send(sign(body + " "))).status).toBe(401);
    expect((await send("sha256=" + "0".repeat(64))).status).toBe(401);
    expect((await send(null)).status).toBe(401);
    const big = "x".repeat(70_000);
    expect((await send(sign(big), big)).status).toBe(413);
  });
});

describe("GET handshake", () => {
  const TOKEN = "verify-token-of-sufficient-length";
  const get = (qs: string) => GET(new Request(`http://localhost/api/notifications/whatsapp/status?${qs}`));

  test("returns the challenge as plain text when the token matches; 403 otherwise; 503 when not configured", async () => {
    vi.stubEnv("WHATSAPP_VERIFY_TOKEN", "");
    expect((await get(`hub.mode=subscribe&hub.verify_token=${TOKEN}&hub.challenge=42`)).status).toBe(503);
    vi.stubEnv("WHATSAPP_VERIFY_TOKEN", TOKEN);
    const ok = await get(`hub.mode=subscribe&hub.verify_token=${TOKEN}&hub.challenge=42`);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("42");
    expect(ok.headers.get("content-type")).toContain("text/plain");
    expect((await get("hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=42")).status).toBe(403);
  });
});
