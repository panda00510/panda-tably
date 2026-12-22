/**
 * 固定窗口限流，按 key 计数，内存里实现。
 * ponytail: 只在单个进程内有效（多实例部署、进程重启都会各算各的、清零）。它是挡脚本的第一道、尽力而为的闸；
 * 真正的硬上限（每个手机号的预订数）在数据库里，不依赖它。多实例上线时换成数据库或 Redis 计数。
 */
export function createRateLimiter(opts: { limit: number; windowMs: number; maxKeys?: number }) {
  const { limit, windowMs, maxKeys = 10_000 } = opts;
  const hits = new Map<string, { count: number; resetAt: number }>();

  /** 记一次并判断：允许返回 ok；超限返回 retryAfterMs（距离窗口结束还有多久）。被拒绝的请求不再累计。 */
  return function hit(key: string, now: number = Date.now()): { ok: true } | { ok: false; retryAfterMs: number } {
    const cur = hits.get(key);
    if (!cur || cur.resetAt <= now) {
      hits.delete(key); // 重开窗口的挪到末尾：Map 按插入顺序遍历，开头就是最先过期的
      // 表满丢最早的一个。内存有上限、每次 O(1)；乱造海量 key 既撑不爆内存，也不会让每次请求扫全表。
      if (hits.size >= maxKeys) hits.delete(hits.keys().next().value!);
      hits.set(key, { count: 1, resetAt: now + windowMs });
      return { ok: true };
    }
    if (cur.count >= limit) return { ok: false, retryAfterMs: cur.resetAt - now };
    cur.count++;
    return { ok: true };
  };
}
