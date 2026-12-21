/**
 * 客户端 IP，只用来限流，不当作身份。取不到返回 undefined（调用方就跳过按 IP 限流，别把所有人归到同一个 "unknown" 上）。
 * ponytail: 信任第一层 x-forwarded-for，部署在可信反向代理之后（Vercel 等）才成立；直接暴露在公网时它可以被伪造，限流会被绕过但不会误伤别人。
 */
export function clientIp(h: Pick<Headers, "get">): string | undefined {
  return h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip")?.trim() || undefined;
}
