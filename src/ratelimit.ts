export function createRateLimiter(limit: number, windowMs = 60_000, now: () => number = Date.now) {
  const hits = new Map<string, number[]>();
  return {
    take(key: string) {
      const t = now();
      const recent = (hits.get(key) ?? []).filter((time) => t - time < windowMs);
      if (recent.length >= limit) {
        hits.set(key, recent);
        return { ok: false as const, retryAfterSec: Math.max(1, Math.ceil((windowMs - (t - recent[0])) / 1000)) };
      }
      recent.push(t);
      hits.set(key, recent);
      if (hits.size > 500) for (const [k, v] of hits) if (!v.some((time) => t - time < windowMs)) hits.delete(k);
      return { ok: true as const, retryAfterSec: 0 };
    },
  };
}
