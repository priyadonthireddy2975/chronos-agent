import { QueryCache } from "../../src/search/cache.js";
import { SearchSession, type SessionDeps } from "../../src/search/session.js";
import { readSearchConfig } from "../../src/config.js";
import type { SearchHit, SearchOutcome, SearchParams } from "../../src/tools/types.js";

export type Register = (name: string, run: () => boolean | Promise<boolean>) => void;

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export const hit = (url: string, content: string, title = "Page", publishedDate: string | null = null): SearchHit => ({ title, url, content, publishedDate });

export type FakeProvider = ((params: SearchParams, timeoutMs: number) => Promise<SearchOutcome>) & { calls: SearchParams[]; active: number; peak: number };

export function fakeProvider(hits: (params: SearchParams) => SearchHit[], delayMs = 0, failWhen?: (params: SearchParams, call: number) => boolean): FakeProvider {
  const fn = (async (params: SearchParams, timeoutMs: number) => {
    fn.calls.push(params);
    const call = fn.calls.length;
    fn.active++;
    fn.peak = Math.max(fn.peak, fn.active);
    try {
      if (delayMs) await sleep(Math.min(delayMs, timeoutMs));
      if (failWhen?.(params, call)) throw new Error("provider down");
      if (delayMs > timeoutMs) throw new Error("timeout");
      return { hits: hits(params), retrievedAt: new Date().toISOString(), cached: false };
    } finally {
      fn.active--;
    }
  }) as FakeProvider;
  fn.calls = [];
  fn.active = 0;
  fn.peak = 0;
  return fn;
}

export function makeSession(provider: FakeProvider, env: Record<string, string> = {}, extra: Partial<SessionDeps> = {}) {
  const options = readSearchConfig({ SEARCH_DEADLINE_MS: "5000", ...env });
  const cache = new QueryCache<SearchOutcome>(options.cacheMaxEntries, extra.clock);
  const pageCache = new QueryCache<string | null>(options.cacheMaxEntries, extra.clock);
  const session = new SearchSession(options, {
    provider,
    pageProvider: async () => null,
    cache,
    pageCache,
    now: () => new Date("2026-12-01T09:00:00Z"),
    ...extra,
  });
  return { session, cache, pageCache, options };
}
