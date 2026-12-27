import { afterEach, describe, expect, test, vi } from "vitest";
import { readPending, submitWithPending, writePending } from "./pending-booking";

const SLUG = "pending-test-branch";

afterEach(() => {
  writePending(SLUG, null);
});

describe("submitWithPending", () => {
  test("recovers the existing booking when staff edited it after a lost reply (idempotency_conflict)", async () => {
    writePending(SLUG, { hash: "h1", key: "key-1" });
    const lookup = vi.fn(async () => "abcdef0123456789abcdef01");
    const post = vi.fn(async () => ({ ok: false as const, reason: "idempotency_conflict" }));

    const outcome = await submitWithPending(SLUG, "h1", { newKey: () => "key-2", lookup, post });
    expect(outcome).toEqual({ kind: "recovered", code: "abcdef0123456789abcdef01" });
    expect(post).toHaveBeenCalledWith("key-1");
    expect(lookup).toHaveBeenCalledWith(SLUG, "key-1");
  });

  test("keeps pending intact if recovery lookup fails with network error after idempotency_conflict", async () => {
    writePending(SLUG, { hash: "h1", key: "key-1" });
    const lookup = vi.fn(async () => {
      throw new Error("offline");
    });
    const post = vi.fn(async () => ({ ok: false as const, reason: "idempotency_conflict" }));

    await expect(submitWithPending(SLUG, "h1", { newKey: () => "key-2", lookup, post })).rejects.toThrow("offline");
    expect(readPending(SLUG)).toEqual({ hash: "h1", key: "key-1" });
  });

  test("clears pending and returns idempotency_conflict when lookup finds nothing at this branch", async () => {
    writePending(SLUG, { hash: "h1", key: "key-1" });
    const lookup = vi.fn(async () => null);
    const post = vi.fn(async () => ({ ok: false as const, reason: "idempotency_conflict" }));

    const outcome = await submitWithPending(SLUG, "h1", { newKey: () => "key-2", lookup, post });
    expect(outcome).toEqual({ kind: "result", result: { ok: false, reason: "idempotency_conflict" } });
    expect(readPending(SLUG)).toBeNull();
  });

  test("preserves pending on rate_limited and clears on other non-network results", async () => {
    const lookup = vi.fn(async () => null);
    const limited = await submitWithPending(SLUG, "h1", {
      newKey: () => "key-1",
      lookup,
      post: async () => ({ ok: false as const, reason: "rate_limited" }),
    });
    expect(limited).toEqual({ kind: "result", result: { ok: false, reason: "rate_limited" } });
    expect(readPending(SLUG)).toEqual({ hash: "h1", key: "key-1" });

    const taken = await submitWithPending(SLUG, "h1", {
      newKey: () => "key-2",
      lookup,
      post: async (k) => {
        expect(k).toBe("key-1");
        return { ok: false as const, reason: "slot_taken" };
      },
    });
    expect(taken).toEqual({ kind: "result", result: { ok: false, reason: "slot_taken" } });
    expect(readPending(SLUG)).toBeNull();
  });
});
