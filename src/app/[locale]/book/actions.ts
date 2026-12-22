"use server";

import { headers } from "next/headers";
import { z } from "zod";
import { clientIp } from "@/lib/client-ip";
import { checkPublicLookup, getReservationByPublicCode } from "@/modules/reservation";
import type { MyBooking } from "@/modules/reservation/components";

const input = z.array(z.string().max(40)).max(5);

/**
 * 首页「我的订座」：设备上记着的几个公开编号里，还没结束的那些。编号本身就是凭证（和确认页一样）。
 * 返回 null = 限流或入参不对：客户端保留记录，不当作「没有」。
 * 店名带全部语种返回、由客户端挑：server action 里拿不到当前语种（next/root-params 只在路由里可用）。
 */
export async function myBookingsAction(raw: string[]): Promise<MyBooking[] | null> {
  const codes = input.safeParse(raw);
  if (!codes.success || !checkPublicLookup(clientIp(await headers())).ok) return null;
  const found = await Promise.all(codes.data.map(async (code) => ({ code, r: await getReservationByPublicCode(code) })));
  const now = new Date();
  return found
    .flatMap(({ code, r }) =>
      r && (r.status === "confirmed" || r.status === "seated") && r.endAt > now
        ? [{ code, branchName: r.branch.name, startAt: r.startAt.toISOString(), timeZone: r.branch.timeZone }]
        : [],
    )
    .sort((a, b) => a.startAt.localeCompare(b.startAt));
}
