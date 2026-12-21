"use server";

import { headers } from "next/headers";
import { z, ZodError } from "zod";
import { clientIp } from "@/lib/client-ip";
import { getActiveBranchBySlug } from "@/modules/branches";
import { createReservation } from "@/modules/reservation";
import type { BookingResult, BookingSubmit } from "@/modules/reservation/components";

// server action 是公开的 POST 端点：入参一律当不可信数据。字段格式的精确校验在 createReservation（zod），这里只拦类型和长度。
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

/** 食客提交订座。无需登录；IP 作为限流键传给 createReservation。预期内的失败以 reason 返回，由页面给出提示。 */
export async function submitBookingAction(raw: BookingSubmit): Promise<BookingResult> {
  const parsed = submitInput.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: "invalid", field: null };
  const { slug, ...input } = parsed.data;

  const branch = await getActiveBranchBySlug(slug);
  if (!branch) return { ok: false, reason: "slot_unavailable" };

  try {
    const r = await createReservation({ ...input, branchId: branch.id }, { clientKey: clientIp(await headers()) });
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
