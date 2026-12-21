import { headers } from "next/headers";
import { getEnv } from "@/lib/env";

/**
 * 二维码里的站点地址（不带结尾斜杠）。生产环境在 .env 里设置 APP_URL（后端变量，不加 NEXT_PUBLIC_ 前缀）；
 * 没设置时取当前请求的域名，本地开发直接可用。调用方要放在 <Suspense> 里（读请求头是运行时数据）。
 */
export async function guestBaseUrl(): Promise<string> {
  const fixed = getEnv().APP_URL;
  if (fixed) return fixed;
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const proto = h.get("x-forwarded-proto")?.split(",")[0]?.trim() ?? (host.startsWith("localhost") || host.startsWith("127.") ? "http" : "https");
  return `${proto}://${host}`;
}
