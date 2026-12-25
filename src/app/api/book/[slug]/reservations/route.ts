import { z, ZodError } from "zod";
import { clientIp } from "@/lib/client-ip";
import { jsonPost, jsonResponse } from "@/lib/json-route";
import { getActiveBranchBySlug } from "@/modules/branches";
import { checkPublicLookup, createReservation, createReservationInput, findCodeByIdempotencyKey } from "@/modules/reservation";
import type { BookingResult } from "@/modules/reservation/components";

// 食客订座页的提交和回查（M12）。公开接口（/api 不经过 proxy 的员工鉴权，也不需要）。

// 入参一律当不可信数据。字段格式的精确校验在 createReservation（zod），这里只拦类型和长度。
const submitInput = z.object({
  slug: z.string().max(80),
  startAt: z.string().max(40),
  partySize: z.number(),
  guestName: z.string().max(200),
  phone: z.string().max(60),
  note: z.string().max(1000).optional(),
  locale: z.string().max(10),
  idempotencyKey: z.string().max(200),
});

/** 提交订座。无需登录；IP 作为限流键传给 createReservation。预期内的失败以 reason 返回，由页面给出提示。 */
async function submit(raw: unknown, clientKey: string | undefined): Promise<BookingResult> {
  const parsed = submitInput.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: "invalid", field: null };
  const { slug, ...input } = parsed.data;

  const branch = await getActiveBranchBySlug(slug);
  if (!branch) return { ok: false, reason: "slot_unavailable" };

  try {
    const r = await createReservation({ ...input, branchId: branch.id }, { clientKey });
    if (!r.ok) {
      return r.reason === "slot_taken" ? { ok: false, reason: r.reason, alternatives: r.alternatives.map((d) => d.toISOString()) } : r;
    }
    const { startAt, endAt, partySize, guestName, note, publicCode } = r.reservation;
    return { ok: true, code: publicCode, reservation: { startAt: startAt.toISOString(), endAt: endAt.toISOString(), partySize, guestName, note } };
  } catch (e) {
    if (e instanceof ZodError) {
      const field = e.issues[0]?.path[0];
      return { ok: false, reason: "invalid", field: field === "phone" ? "phone" : field === "guestName" ? "name" : field === "note" ? "note" : null };
    }
    throw e;
  }
}

export async function POST(request: Request, ctx: RouteContext<"/api/book/[slug]/reservations">) {
  const { slug } = await ctx.params;
  return jsonPost(request, (body) => submit({ ...(body as object), slug }, clientIp(request.headers)));
}

// 「上一次提交到底订上没有」：订座页超时或刷新后、换一份内容再提交前问一次。键是浏览器生成的随机数，知道它的人就是提交的人。
export async function GET(request: Request, ctx: RouteContext<"/api/book/[slug]/reservations">) {
  // 和确认页同一个限流桶。
  if (!checkPublicLookup(clientIp(request.headers)).ok) return jsonResponse({ error: "rate_limited" }, 429);
  const key = createReservationInput.shape.idempotencyKey.safeParse(new URL(request.url).searchParams.get("key"));
  const branch = key.success ? await getActiveBranchBySlug((await ctx.params).slug) : null;
  const code = branch && key.data ? await findCodeByIdempotencyKey(branch.id, key.data) : null;
  return code ? jsonResponse({ code }) : jsonResponse({ error: "not_found" }, 404);
}
