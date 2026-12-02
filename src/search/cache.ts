import type { SearchParams } from "../tools/types.js";
import { normalizeQuery } from "./normalize.js";
import { resolveWindow, windowDays, type Window } from "./window.js";

export type CacheStats = { hits: number; misses: number; bypasses: number; expired: number };

type Entry<T> = { storedAt: number; expires: number; value: Promise<T> };

export class QueryCache<T> {
  private readonly map = new Map<string, Entry<T>>();
  readonly stats: CacheStats = { hits: 0, misses: 0, bypasses: 0, expired: 0 };

  constructor(
    private readonly maxEntries: number,
    private readonly clock: () => number = Date.now,
  ) {}

  get size() {
    return this.map.size;
  }

  lookup(key: string, options: { bypass?: boolean; maxAgeMs?: number } = {}): Promise<T> | undefined {
    if (options.bypass) {
      this.stats.bypasses++;
      return undefined;
    }
    const entry = this.map.get(key);
    const now = this.clock();
    if (!entry) {
      this.stats.misses++;
      return undefined;
    }
    if (entry.expires <= now || (options.maxAgeMs !== undefined && now - entry.storedAt > options.maxAgeMs)) {
      this.map.delete(key);
      this.stats.expired++;
      this.stats.misses++;
      return undefined;
    }
    this.stats.hits++;
    return entry.value;
  }

  store(key: string, value: Promise<T>, ttlMs: number) {
    if (ttlMs <= 0) return;
    const now = this.clock();
    this.map.set(key, { storedAt: now, expires: now + ttlMs, value });
    value.catch(() => {
      if (this.map.get(key)?.value === value) this.map.delete(key);
    });
    while (this.map.size > this.maxEntries) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }

  delete(key: string) {
    this.map.delete(key);
  }

  clear() {
    this.map.clear();
  }
}

export function cacheKey(params: SearchParams, window: Window) {
  return JSON.stringify({
    q: normalizeQuery(params.query).canonical,
    t: params.topic ?? "general",
    d: [...(params.domains ?? [])].map((d) => d.toLowerCase().trim()).sort(),
    f: window.from,
    u: window.to,
  });
}

export function ttlFor(
  params: SearchParams,
  now: Date,
  limits: { ttlVolatileMs: number; ttlStableMs: number; volatileWindowDays: number },
) {
  const window = resolveWindow(params, now);
  const span = windowDays(window);
  const volatile =
    params.topic === "news" ||
    params.topic === "finance" ||
    params.timeRange === "day" ||
    params.timeRange === "week" ||
    (span !== null && span <= limits.volatileWindowDays);
  return volatile ? limits.ttlVolatileMs : limits.ttlStableMs;
}
