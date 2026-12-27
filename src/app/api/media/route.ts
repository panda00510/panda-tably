import { z } from "zod";
import { sameOrigin } from "@/lib/json-route";
import { getCurrentStaff, hasRole } from "@/modules/auth";
import { uploadDishPhoto } from "@/modules/hq-menu";
import { ImageError, MAX_UPLOAD_BYTES } from "@/modules/media";

// 上传菜品照片：POST /api/media?x=0.5&y=0.5，请求体就是图片文件本身。只有总部管理员。
// 用 route handler 而不是 server action：server action 请求体默认限 1MB（不想为一个功能放宽全站），而且拿不到上传进度。
// 防 CSRF：和其他写接口一样核对 Origin；另外只收 image/* 或 application/octet-stream（跨站发送要先过 CORS 预检，本站不放行），会话 cookie 是 SameSite=Lax。
// 请求体大小看 content-length 就够：没有它直接拒，有它时 HTTP 分帧保证读不出更多。

const NO_STORE = { "Cache-Control": "no-store" };
const fail = (status: number, error: string) => Response.json({ error }, { status, headers: NO_STORE });
const position = z.coerce.number().min(0).max(1).catch(0.5);

export async function POST(request: Request) {
  if (!sameOrigin(request.headers)) return fail(403, "forbidden");
  const staff = await getCurrentStaff();
  if (!staff) return fail(401, "unauthorized");
  if (!hasRole(staff, "hq_admin")) return fail(403, "forbidden");
  if (!/^(image\/|application\/octet-stream)/.test(request.headers.get("content-type") ?? "")) return fail(415, "unsupported");
  // 先看声明的大小，超了就不读请求体。
  const length = Number(request.headers.get("content-length") ?? NaN);
  if (!Number.isFinite(length)) return fail(411, "failed");
  if (length > MAX_UPLOAD_BYTES) return fail(413, "tooLarge");

  const params = new URL(request.url).searchParams;
  const focus = { x: position.parse(params.get("x") ?? 0.5), y: position.parse(params.get("y") ?? 0.5) };
  try {
    const { url } = await uploadDishPhoto(Buffer.from(await request.arrayBuffer()), focus);
    return Response.json({ url }, { headers: NO_STORE });
  } catch (e) {
    if (e instanceof ImageError) return fail(e.code === "tooLarge" ? 413 : 422, e.code);
    throw e;
  }
}
