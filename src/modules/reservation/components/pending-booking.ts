// 「发出去了、还不知道结果」的那一次订座。发送前记下内容指纹的哈希和幂等键（不存姓名、电话原文），有明确结果就清掉。
// 超时、断网、刷新之后凭它：同样的内容沿用同一个键，换了内容先问服务端上一次订上没有——两种情况都不会订出两条。

export type Pending = { hash: string; key: string; /** 员工代订用：更早几次结果不明的键。 */ older?: string[] };

const storageKey = (slug: string) => `booking-pending:${slug}`;
// sessionStorage 可能用不了（隐私模式、被浏览器禁掉）：内存里也留一份，不刷新时照样认得出重试。
const memory = new Map<string, Pending>();

export function readPending(slug: string): Pending | null {
  try {
    const raw = sessionStorage.getItem(storageKey(slug));
    if (raw) return JSON.parse(raw) as Pending;
  } catch {}
  return memory.get(slug) ?? null;
}

export function writePending(slug: string, pending: Pending | null): void {
  if (pending) memory.set(slug, pending);
  else memory.delete(slug);
  try {
    if (pending) sessionStorage.setItem(storageKey(slug), JSON.stringify(pending));
    else sessionStorage.removeItem(storageKey(slug));
  } catch {}
}

/** 内容指纹的短哈希（FNV-1a）。不用 crypto.subtle：局域网 http 调试页里没有它。万一撞了也只是沿用旧键，服务端按内容核对、拒绝，再点一次就好。 */
export function fingerprintHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(16);
}

/** 这个键在本店订出过没有：订出过返回公开编号，没有返回 null；问不到（断网、超时、限流）抛错。 */
export async function lookupBooking(slug: string, key: string): Promise<string | null> {
  const res = await fetch(`/api/book/${encodeURIComponent(slug)}/reservations?key=${encodeURIComponent(key)}`, { cache: "no-store", signal: AbortSignal.timeout(8000) });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return ((await res.json()) as { code: string }).code;
}

/**
 * 提交订座并在内容变动或重放冲突（员工刚改过时间 / 资料）时按原键回查，防止回信丢失后订出两条。
 * 断网 / 超时抛错时保留记录，再点一次仍安全。
 */
export async function submitWithPending<T extends { ok: true } | { ok: false; reason: string }>(
  slug: string,
  hash: string,
  deps: {
    newKey: () => string;
    lookup: (slug: string, key: string) => Promise<string | null>;
    post: (key: string) => Promise<T>;
  },
): Promise<{ kind: "recovered"; code: string } | { kind: "result"; result: T }> {
  let pending = readPending(slug);
  if (pending && pending.hash !== hash) {
    // 上一次结果不明、这次内容变了：先确认上一次没订上，免得一个人订出两条。
    const code = await deps.lookup(slug, pending.key);
    if (code) return { kind: "recovered", code };
    pending = null;
  }
  pending ??= { hash, key: deps.newKey() };
  writePending(slug, pending);
  const result = await deps.post(pending.key);
  if (!result.ok && result.reason === "idempotency_conflict") {
    // 上一次其实订上了、之后被员工改了时间或资料，重放校验会报冲突：按原键回查，避免清掉记录后订出第二条。
    const code = await deps.lookup(slug, pending.key);
    if (code) return { kind: "recovered", code };
  }
  // 限流时这次什么都没做，同样内容的上一次结果仍然不明，记录留着。
  if (result.ok || result.reason !== "rate_limited") writePending(slug, null);
  return { kind: "result", result };
}
