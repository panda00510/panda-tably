"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { decidePath, landingPath, safeNextPath } from "./policy";
import { getCurrentStaff } from "./current";
import { login, logout, SESSION_COOKIE, sessionCookieOptions, setStaffLocale } from "./service";
import { textInput } from "@/lib/input";

export type LoginState = { error?: "invalid_input" | "invalid_credentials" | "rate_limited"; email?: string };

const loginForm = z.object({
  email: textInput().trim().max(254),
  password: z.string().min(1).max(128),
  next: z.string().max(2048).optional(),
});

/** 客户端 IP，仅用于登录限流。ponytail: 信任第一层 x-forwarded-for，部署在可信反向代理之后才成立（Vercel 等平台满足）。 */
async function clientIp() {
  const h = await headers();
  return h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || "unknown";
}

export async function loginAction(_prev: LoginState, formData: FormData): Promise<LoginState> {
  if (!(formData instanceof FormData)) return { error: "invalid_input" };
  const parsed = loginForm.safeParse(Object.fromEntries(formData));
  if (!parsed.success) return { error: "invalid_input", email: String(formData.get("email") ?? "").slice(0, 254) };

  const { email, password, next } = parsed.data;
  const result = await login(email, password, await clientIp());
  if (!result.ok) return { error: result.reason, email };

  const jar = await cookies();
  jar.set(SESSION_COOKIE, result.token, sessionCookieOptions(result.expiresAt));
  // 登录后界面切到该员工自己的语种偏好。
  jar.set("NEXT_LOCALE", result.staff.locale, { sameSite: "lax", path: "/", maxAge: 60 * 60 * 24 * 365 });

  // 只跳回站内、且该员工有权限的地址；否则去自己的工作台。
  const target = safeNextPath(next);
  redirect(target && decidePath(new URL(target, "http://x").pathname, result.staff).kind === "allow" ? target : landingPath(result.staff));
}

export async function logoutAction() {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) await logout(token);
  jar.delete(SESSION_COOKIE);
  redirect("/login");
}

/** 已登录员工切换界面语种时，顺带记到账号上（语种 cookie 由切换组件自己设置）。未登录时什么都不做。 */
export async function saveMyLocaleAction(locale: string) {
  const staff = await getCurrentStaff();
  if (staff) await setStaffLocale(staff.id, locale);
}
