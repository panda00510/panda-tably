/**
 * 客户端 IP，只用来限流，不当作身份。取不到返回 undefined（调用方就跳过按 IP 限流，别把所有人归到同一个 "unknown" 上）。
 * 取 x-forwarded-for 的**最后一段**：离应用最近的那层代理写的。代理覆盖这个头（Caddy 默认）时只有这一段；
 * 代理是往后追加时（nginx、IIS 的常见默认），前面几段是客户端自己编的，不能信。
 * ponytail: 按「前面只有一层可信代理」算。套两层（如 CDN + Caddy）要让内层代理把真实客户端 IP 覆盖进这个头；
 * 没有代理、直接暴露时这个头可以随便伪造，按 IP 的限流会被绕过（按桌码 / 手机号 / 邮箱的限流还在；登录只剩按邮箱总数的兜底：15 分钟 30 次）。
 */
export function clientIp(h: Pick<Headers, "get">): string | undefined {
  const last = h.get("x-forwarded-for")?.split(",").at(-1)?.trim().replace(/^(\d+\.\d+\.\d+\.\d+|\[[^\]]*\]):\d+$/, "$1"); // 去端口号（IIS ARR 会带）
  return last || h.get("x-real-ip")?.trim() || undefined;
}
