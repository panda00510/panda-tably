import { afterEach, describe, expect, test, vi } from "vitest";
import { postJson } from "./post-json";

afterEach(() => vi.unstubAllGlobals());

describe("postJson", () => {
  test("a request that never answers is aborted at the timeout", async () => {
    let aborted = false;
    vi.stubGlobal("fetch", (_url: string, init: RequestInit) =>
      new Promise((_, reject) =>
        init.signal!.addEventListener("abort", () => {
          aborted = true;
          reject(init.signal!.reason);
        }),
      ),
    );
    await expect(postJson("/x", {}, 20)).rejects.toMatchObject({ name: "TimeoutError" });
    expect(aborted).toBe(true);
  });

  test("non-2xx throws with the status; 2xx returns the JSON", async () => {
    vi.stubGlobal("fetch", async () => new Response("{}", { status: 401 }));
    await expect(postJson("/x", {})).rejects.toMatchObject({ status: 401 });
    vi.stubGlobal("fetch", async () => Response.json({ ok: true }));
    await expect(postJson("/x", {})).resolves.toEqual({ ok: true });
  });
});
