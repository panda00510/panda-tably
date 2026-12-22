"use server";

import { headers } from "next/headers";
import { clientIp } from "@/lib/client-ip";
import { guestAddLine, guestChangeQuantity, guestRequest, guestSetQuantity, guestSubmit } from "@/modules/qr-ordering";
import type { AddLineInput, GuestAddResult, GuestRequestResult, GuestSetQuantityResult, GuestSubmitResult, SubmitInput } from "@/modules/qr-ordering";

// server action 是公开的 POST 端点：入参一律当不可信数据。每个 action 都由 guest* 函数用 token 重新解析出开着的会话，
// 校验入参并限流；客户端传的 sessionId 根本不存在于这些入口里。
// sessionKey 由页面绑定（打开页面时那一拨客人的会话凭据）：换了一拨客人后旧页面的操作一律 closed。

export async function addLineAction(sessionKey: string, token: string, input: AddLineInput): Promise<GuestAddResult> {
  return guestAddLine(token, clientIp(await headers()), input, sessionKey);
}

export async function setQuantityAction(sessionKey: string, token: string, lineId: number, quantity: number): Promise<GuestSetQuantityResult> {
  return guestSetQuantity(token, clientIp(await headers()), lineId, quantity, sessionKey);
}

export async function changeQuantityAction(sessionKey: string, token: string, lineId: number, delta: number, changeKey: string): Promise<GuestSetQuantityResult> {
  return guestChangeQuantity(token, clientIp(await headers()), lineId, delta, changeKey, sessionKey);
}

export async function submitAction(sessionKey: string, token: string, input: SubmitInput): Promise<GuestSubmitResult> {
  return guestSubmit(token, clientIp(await headers()), input, sessionKey);
}

export async function serviceAction(sessionKey: string, token: string, kind: string, on: boolean): Promise<GuestRequestResult> {
  return guestRequest(token, clientIp(await headers()), kind, on, sessionKey);
}
