import { inArray } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, beforeEach, describe, expect, test, vi } from "vitest";
import { db, pool } from "@/lib/db";
import { MAX_UPLOAD_BYTES, mediaHash } from "@/modules/media";
import { mediaAssets } from "@/modules/media/schema"; // eslint-disable-line no-restricted-imports -- 测试清理数据

// 上传（POST /api/media）和读取（GET /media/<hash>.webp）。登录态用假的，其余走真实 service 和数据库。
const who = vi.hoisted(() => ({ staff: null as null | { role: "hq_admin" | "branch_manager" | "branch_staff" } }));
vi.mock("@/modules/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/modules/auth")>()),
  getCurrentStaff: vi.fn(async () => who.staff),
}));
// 包一层只为看有没有被调用；不数整张表的行数，别的测试文件会同时往里写。
const upload = vi.hoisted(() => vi.fn());
vi.mock("@/modules/hq-menu", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/modules/hq-menu")>();
  upload.mockImplementation(real.uploadDishPhoto);
  return { ...real, uploadDishPhoto: upload };
});
const { POST } = await import("./route");
const { GET } = await import("../../media/[hash]/route");

const hashes: string[] = [];
afterAll(async () => {
  if (hashes.length) await db.delete(mediaAssets).where(inArray(mediaAssets.hash, hashes));
  await pool.end();
});
beforeEach(() => {
  who.staff = { role: "hq_admin" };
});

const jpeg = () => sharp({ create: { width: 80, height: 60, channels: 3, background: { r: 10, g: 120, b: Math.random() * 255 } } }).jpeg().toBuffer();
const post = (body: Buffer, headers: Record<string, string> = {}) =>
  POST(
    new Request("http://test/api/media?x=0.5&y=0.5", {
      method: "POST",
      headers: { "content-type": "image/jpeg", "content-length": String(body.length), ...headers },
      body: new Uint8Array(body),
    }),
  );
const read = (file: string) => GET(new Request(`http://test/media/${file}`), { params: Promise.resolve({ hash: file }) });

describe("POST /api/media", () => {
  test.each([
    ["signed out", null, 401],
    ["a branch manager", { role: "branch_manager" as const }, 403],
    ["branch staff", { role: "branch_staff" as const }, 403],
  ])("refuses %s and stores nothing", async (_, staff, status) => {
    who.staff = staff;
    upload.mockClear();
    expect((await post(await jpeg())).status).toBe(status);
    expect(upload).not.toHaveBeenCalled();
  });

  test("refuses content types a cross-site form could send, oversize declarations and junk", async () => {
    expect((await post(await jpeg(), { "content-type": "text/plain" })).status).toBe(415);
    const big = await post(await jpeg(), { "content-length": String(MAX_UPLOAD_BYTES + 1) });
    expect([big.status, await big.json()]).toEqual([413, { error: "tooLarge" }]);
    const svg = await post(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>"), { "content-type": "image/svg+xml" });
    expect([svg.status, await svg.json()]).toEqual([422, { error: "unsupported" }]);
  });

  test("refuses a cross-origin upload and stores nothing; same origin is fine", async () => {
    upload.mockClear();
    for (const origin of ["https://evil.example", "null"]) expect((await post(await jpeg(), { origin, host: "test" })).status, origin).toBe(403);
    expect(upload).not.toHaveBeenCalled();
    // 同源（经反向代理时看 x-forwarded-host）照常上传。
    const ok = await post(await jpeg(), { origin: "https://eat.example", host: "127.0.0.1:3000", "x-forwarded-host": "eat.example" });
    expect(ok.status).toBe(200);
    hashes.push(mediaHash(((await ok.json()) as { url: string }).url)!);
  });

  test("stores the photo and serves it as immutable WebP", async () => {
    const res = await post(await jpeg());
    expect(res.status).toBe(200);
    const { url } = (await res.json()) as { url: string };
    hashes.push(mediaHash(url)!);

    const file = url.slice("/media/".length);
    const served = await read(file);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("image/webp");
    expect(served.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(served.headers.get("x-content-type-options")).toBe("nosniff");
    const bytes = Buffer.from(await served.arrayBuffer());
    expect(served.headers.get("content-length")).toBe(String(bytes.length));
    expect((await sharp(bytes).metadata()).format).toBe("webp");
  });

  test("unknown or malformed names are 404 and never cached", async () => {
    for (const file of [`${"f".repeat(64)}.webp`, "nope.webp", `${"f".repeat(64)}.png`, "..%2F..%2Fetc"]) {
      const res = await read(file);
      expect(res.status, file).toBe(404);
      expect(res.headers.get("cache-control")).toBe("no-store");
    }
  });
});
