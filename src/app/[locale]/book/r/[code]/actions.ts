"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { dateInput } from "@/lib/input";
import { clientIp } from "@/lib/client-ip";
import { checkPublicLookup, getGuestChangeSlots, PUBLIC_CODE_PATTERN } from "@/modules/reservation";
import type { SlotsResponse } from "@/modules/reservation/components";

// 改时间面板读可订时段（取消 / 改时间的提交走 /api/book/r/<编号>/…）。server action 是公开端点：编号就是凭证，入参逐个校验，按 IP 限流（和确认页同一个桶）。
const codeInput = z.string().regex(PUBLIC_CODE_PATTERN);
const limited = async () => !checkPublicLookup(clientIp(await headers())).ok;

export async function changeSlotsAction(code: string, date: string): Promise<SlotsResponse | null> {
  if (!codeInput.safeParse(code).success || !dateInput.safeParse(date).success) return null;
  if (await limited()) return null;
  const { slots, nextDates } = await getGuestChangeSlots(code, date);
  return { slots: slots.map((s) => s.toISOString()), nextDates };
}
