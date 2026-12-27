import { describe, expect, test } from "vitest";
import { resolveBillLoad } from "./bill-panel";

describe("resolveBillLoad", () => {
  test("401 / 403 maps only to expired, never to network failed", async () => {
    const unauthorized = Object.assign(new Error("HTTP 401"), { status: 401 });
    const forbidden = Object.assign(new Error("HTTP 403"), { status: 403 });
    expect(await resolveBillLoad(() => Promise.reject(unauthorized))).toEqual({ kind: "expired" });
    expect(await resolveBillLoad(() => Promise.reject(forbidden))).toEqual({ kind: "expired" });
  });

  test("network / 5xx errors map to failed; business errors and bills pass through", async () => {
    expect(await resolveBillLoad(() => Promise.reject(new TypeError("offline")))).toEqual({ kind: "error", error: "failed" });
    expect(await resolveBillLoad(() => Promise.reject(Object.assign(new Error("HTTP 500"), { status: 500 })))).toEqual({ kind: "error", error: "failed" });
    expect(await resolveBillLoad(async () => ({ ok: false, error: "badState" }))).toEqual({ kind: "error", error: "badState" });
  });
});
