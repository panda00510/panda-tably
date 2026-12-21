"use server";

import { refresh } from "next/cache";
import { requireRole } from "@/modules/auth";
import { anonymiseMemberData } from "./anonymise";

export type AnonymiseActionResult = { ok: true } | { ok: false; error: "forbidden" | "not_found" | "live_bookings"; live?: number };

/**
 * 会员匿名化的 server action。可被任何页面调用，所以先自己查角色（总部管理员，否则 403 / 跳登录）；
 * 服务层还会按操作者 id 从数据库再查一次角色。不可逆；返回值只有错误码，不带任何会员资料。
 */
export async function anonymiseMemberAction(memberId: number): Promise<AnonymiseActionResult> {
  const me = await requireRole("hq_admin");
  const result = await anonymiseMemberData(me.id, memberId);
  if (!result.ok) return result.error === "live_bookings" ? { ok: false, error: result.error, live: result.live } : { ok: false, error: result.error };
  refresh();
  return { ok: true };
}
