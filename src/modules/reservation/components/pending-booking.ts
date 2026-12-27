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
