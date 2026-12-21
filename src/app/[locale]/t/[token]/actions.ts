"use server";

import { headers } from "next/headers";
import { clientIp } from "@/lib/client-ip";
import { guestAddLine, guestChangeQuantity, guestSetQuantity, guestSubmit } from "@/modules/qr-ordering";
import type { AddLineInput, GuestAddResult, GuestSetQuantityResult, GuestSubmitResult, SubmitInput } from "@/modules/qr-ordering";

// server action 是公开的 POST 端点：入参一律当不可信数据。每个 action 都由 guest* 函数用 token 重新解析出开着的会话，
// 校验入参并限流；客户端传的 sessionId 根本不存在于这些入口里。

export async function addLineAction(token: string, input: AddLineInput): Promise<GuestAddResult> {
  return guestAddLine(token, clientIp(await headers()), input);
}

export async function setQuantityAction(token: string, lineId: number, quantity: number): Promise<GuestSetQuantityResult> {
  return guestSetQuantity(token, clientIp(await headers()), lineId, quantity);
}

export async function changeQuantityAction(token: string, lineId: number, delta: number, changeKey: string): Promise<GuestSetQuantityResult> {
  return guestChangeQuantity(token, clientIp(await headers()), lineId, delta, changeKey);
}

export async function submitAction(token: string, input: SubmitInput): Promise<GuestSubmitResult> {
  return guestSubmit(token, clientIp(await headers()), input);
}
