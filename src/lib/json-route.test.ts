import { describe, expect, test } from "vitest";
import { jsonPost, jsonResponse } from "./json-route";

const post = (headers: Record<string, string>, body = "{}") =>
  new Request("http://app.test/x", { method: "POST", headers: { "content-type": "application/json", host: "app.test", ...headers }, body });
const status = async (request: Request) => (await jsonPost(request, async (body) => ({ body }))).status;

describe("jsonPost", () => {
  test("same-origin check matches Next server actions: x-forwarded-host first value, else host; `null` refused; no Origin allowed", async () => {
    expect(await status(post({}))).toBe(200);
    expect(await status(post({ origin: "http://app.test" }))).toBe(200);
    expect(await status(post({ origin: "https://public.test", "x-forwarded-host": "public.test, app.test" }))).toBe(200);
    expect(await status(post({ origin: "http://app.test", "x-forwarded-host": "public.test" }))).toBe(403);
    expect(await status(post({ origin: "http://evil.test" }))).toBe(403);
    expect(await status(post({ origin: "http://app.test:8080" }))).toBe(403);
    expect(await status(post({ origin: "null" }))).toBe(403);
    expect(await status(post({ origin: "garbage" }))).toBe(403);
  });

  test("only JSON, at most 1 MB, must parse; every reply is no-store", async () => {
    expect(await status(post({ "content-type": "text/plain" }))).toBe(415);
    expect(await status(post({ "content-type": "application/x-www-form-urlencoded" }))).toBe(415);
    expect(await status(post({ "content-type": "application/json; charset=utf-8" }))).toBe(200);
    expect(await status(post({}, JSON.stringify("x".repeat(1024 * 1024))))).toBe(413);
    expect(await status(post({}, "{nope"))).toBe(400);
    const ok = await jsonPost(post({}), async () => ({ ok: false, reason: "invalid" }));
    expect([ok.status, ok.headers.get("cache-control"), await ok.json()]).toEqual([200, "no-store", { ok: false, reason: "invalid" }]);
    const own = await jsonPost(post({}), async () => jsonResponse({ error: "unauthorized" }, 401));
    expect([own.status, own.headers.get("cache-control")]).toEqual([401, "no-store"]);
    expect((await jsonPost(post({ origin: "http://evil.test" }), async () => null)).headers.get("cache-control")).toBe("no-store");
  });
});
