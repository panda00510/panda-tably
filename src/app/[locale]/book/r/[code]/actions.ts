"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { dateInput } from "@/lib/input";
import { clientIp } from "@/lib/client-ip";
import { cancelByGuest, changeTimeByGuest, checkPublicLookup, getGuestChangeSlots, PUBLIC_CODE_PATTERN, type GuestResult } from "@/modules/reservation";
import type { GuestActionResult, SlotsResponse } from "@/modules/reservation/components";

// 客人自助取消 / 改时间。server action 是公开端点：编号就是凭证，入参逐个校验，按 IP 限流（和确认页同一个桶）。
const codeInput = z.string().regex(PUBLIC_CODE_PATTERN);
const limited = async () => !checkPublicLookup(clientIp(await headers())).ok;

const toResult = (r: GuestResult): GuestActionResult =>
  !r.ok && r.reason === "slot_taken" ? { ok: false, reason: r.reason, alternatives: r.alternatives.map((d) => d.toISOString()) } : (r as GuestActionResult);

export async function cancelBookingAction(code: string): Promise<GuestActionResult> {
  if (!codeInput.safeParse(code).success) return { ok: false, reason: "not_found" };
  if (await limited()) return { ok: false, reason: "rate_limited" };
  return toResult(await cancelByGuest(code));
}

export async function changeBookingAction(code: string, startAt: string): Promise<GuestActionResult> {
  if (!codeInput.safeParse(code).success) return { ok: false, reason: "not_found" };
  const at = z.iso.datetime({ offset: true }).safeParse(startAt);
  if (!at.success) return { ok: false, reason: "slot_unavailable" };
  if (await limited()) return { ok: false, reason: "rate_limited" };
  return toResult(await changeTimeByGuest(code, new Date(at.data)));
}

export async function changeSlotsAction(code: string, date: string): Promise<SlotsResponse | null> {
  if (!codeInput.safeParse(code).success || !dateInput.safeParse(date).success) return null;
  if (await limited()) return null;
  const { slots, nextDates } = await getGuestChangeSlots(code, date);
  return { slots: slots.map((s) => s.toISOString()), nextDates };
}
