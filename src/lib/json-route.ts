/**
 * 写接口（POST + JSON 的 route handler）共用的外壳。server action 原来自带的防护在这里补齐：
 * 只收 application/json（跨站发这种请求要先过 CORS 预检，本站不放行）、跨站校验和 Next 的 server action 一致、请求体最大 1MB。
 * 业务结果（包括限流、校验不过）原样用 200 返回；非 200 只表示请求本身没被受理。响应一律不缓存。
 */
const MAX_BYTES = 1024 * 1024;

export const jsonResponse = (data: unknown, status = 200) => Response.json(data, { status, headers: { "Cache-Control": "no-store" } });

/** `handle` 收解析好的请求体（不可信），返回业务结果（200）或自己造的 Response（如 401 / 403）。 */
export async function jsonPost(request: Request, handle: (body: unknown) => Promise<unknown>): Promise<Response> {
  if (request.headers.get("content-type")?.split(";")[0]!.trim().toLowerCase() !== "application/json") return jsonResponse({ error: "unsupported" }, 415);
  if (!sameOrigin(request.headers)) return jsonResponse({ error: "forbidden" }, 403);
  const text = await readCapped(request);
  if (text === null) return jsonResponse({ error: "too_large" }, 413);
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return jsonResponse({ error: "invalid" }, 400);
  }
  const result = await handle(body);
  return result instanceof Response ? result : jsonResponse(result);
}

/** 有 Origin 时，它的 host 要等于 x-forwarded-host 的第一个值（没有则 host）；`Origin: null` 不放行。没有 Origin 放行（不是浏览器跨站发的）。 */
export function sameOrigin(headers: Headers): boolean {
  const origin = headers.get("origin");
  if (origin === null) return true;
  const host = headers.get("x-forwarded-host")?.split(",")[0]!.trim() || headers.get("host");
  return URL.canParse(origin) && new URL(origin).host === host;
}

/** 超过上限返回 null。边读边数：Content-Length 可以没有、也可以是假的。 */
async function readCapped(request: Request): Promise<string | null> {
  if (Number(request.headers.get("content-length")) > MAX_BYTES) return null;
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  for (let size = 0; ; ) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks).toString("utf8");
    size += value.byteLength;
    if (size > MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
}
