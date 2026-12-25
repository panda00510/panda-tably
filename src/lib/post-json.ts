/**
 * 浏览器里的写请求。超时会真正中断请求——server action 做不到：它在浏览器端排队、一次只发一个，本身没有超时。
 * 非 2xx 抛带 status 的错误，超时抛 TimeoutError，断网抛 TypeError；业务上的失败（限流、校验不过……）在返回值里。
 * 超时只代表「没等到回应」，服务端可能已经办成了：调用方重试时要能认出同一次操作。
 */
export async function postJson<T>(url: string, body: unknown, timeoutMs = 8000): Promise<T> {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  return (await res.json()) as T;
}

/** postJson 抛的错是不是登录失效（401 / 403）：重试没用，界面提示重新登录。 */
export const isSignedOut = (e: unknown) => [401, 403].includes((e as { status?: number } | null)?.status ?? 0);
