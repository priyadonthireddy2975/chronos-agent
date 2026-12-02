import { normalizeQuery, sameQuery } from "../../src/search/normalize.js";
import { cacheKey, ttlFor, QueryCache } from "../../src/search/cache.js";
import { resolveWindow } from "../../src/search/window.js";
import { readSearchConfig } from "../../src/config.js";
import { runSearch } from "../../src/agent/searchTool.js";
import { estimateCostUsd } from "../../src/metrics.js";
import { fakeProvider, hit, makeSession, sleep, type Register } from "./util.js";

const now = new Date("2026-12-01T09:00:00Z");
const limits = { ttlVolatileMs: 300_000, ttlStableMs: 1_800_000, volatileWindowDays: 14 };
const page = (q: string) => [hit(`https://${q.split(" ")[0].toLowerCase()}.example/pricing`, `${q} costs $9 per month and was updated recently for all customers.`)];

export default function register(test: Register) {
  test("normalize: filler words and case do not change the query", () => sameQuery("The Zorbex Pricing, please", "zorbex pricing"));
  test("normalize: word order is ignored only for plain keyword queries", () => sameQuery("zorbex pricing plans", "plans pricing zorbex"));
  test("normalize: negation is preserved and disables reordering", () =>
    !sameQuery("zorbex pricing not enterprise", "zorbex pricing enterprise") && !sameQuery("not zorbex pricing", "zorbex not pricing") && normalizeQuery("zorbex isn't free").negated);
  test("normalize: dates and years are preserved", () =>
    !sameQuery("zorbex changes since 24 November 2026", "zorbex changes since 24 November 2025") &&
    !sameQuery("zorbex release 2026-11-24", "zorbex release 2026-11-25") &&
    normalizeQuery("zorbex changes since 24 Nov 2026").tokens.includes("2026"));
  test("normalize: temporal qualifiers keep their direction", () =>
    !sameQuery("zorbex releases before 2026", "zorbex releases after 2026") && !sameQuery("zorbex latest release", "zorbex release"));
  test("normalize: direction words stop reordering so a migration is not its reverse", () =>
    !sameQuery("migrate from alpha to beta", "migrate from beta to alpha") && sameQuery("migrate from alpha to beta", "Migrate from Alpha to Beta"));
  test("normalize: entities and numbers survive", () => {
    const n = normalizeQuery("Zorbex Basic $6.50 per user v22.1");
    return ["zorbex", "basic", "$6.50", "v22.1"].every((t) => n.tokens.includes(t));
  });

  test("window: a relative range resolves to absolute dates", () => {
    const w = resolveWindow({ timeRange: "week" }, now);
    return w.from === "2026-11-24" && w.to === "2026-12-01";
  });
  test("cache key: the same query with a different since date is a different entry", () =>
    cacheKey({ query: "zorbex pricing", since: "2026-11-24" }, resolveWindow({ since: "2026-11-24" }, now)) !==
    cacheKey({ query: "zorbex pricing", since: "2026-11-30" }, resolveWindow({ since: "2026-11-30" }, now)));
  test("cache key: a relative range on another day is a different entry", () => {
    const params = { query: "zorbex news", timeRange: "week" as const };
    return cacheKey(params, resolveWindow(params, now)) !== cacheKey(params, resolveWindow(params, new Date("2026-12-02T09:00:00Z")));
  });
  test("cache key: equivalent queries share an entry, negated ones do not", () => {
    const k = (q: string) => cacheKey({ query: q }, resolveWindow({}, now));
    return k("Zorbex pricing") === k("pricing zorbex") && k("zorbex pricing not enterprise") !== k("zorbex pricing enterprise");
  });
  test("ttl: news and recent windows are volatile, long windows are stable, and both are configurable", () => {
    const volatile = ttlFor({ query: "x", topic: "news" }, now, limits) === limits.ttlVolatileMs && ttlFor({ query: "x", since: "2026-11-25" }, now, limits) === limits.ttlVolatileMs;
    const stable = ttlFor({ query: "x" }, now, limits) === limits.ttlStableMs && ttlFor({ query: "x", since: "2026-03-01" }, now, limits) === limits.ttlStableMs;
    const tuned = ttlFor({ query: "x" }, now, { ...limits, ttlStableMs: 42 }) === 42;
    return volatile && stable && tuned;
  });
  test("config: budgets, concurrency, deadlines and TTLs come from the environment, bad values fall back", () => {
    const c = readSearchConfig({ SEARCH_MAX_PER_TURN: "3", SEARCH_CONCURRENCY: "2", SEARCH_DEADLINE_MS: "9000", CACHE_TTL_STABLE_SEC: "10", CACHE_TTL_VOLATILE_SEC: "-5", EXTRACT_MAX_PER_TURN: "abc" });
    return c.maxPerTurn === 3 && c.concurrency === 2 && c.deadlineMs === 9000 && c.ttlStableMs === 10_000 && c.ttlVolatileMs === 300_000 && c.maxExtractsPerTurn === 2;
  });

  test("cache: an entry expires after its ttl", async () => {
    let t = 0;
    const cache = new QueryCache<number>(10, () => t);
    cache.store("k", Promise.resolve(1), 100);
    t = 50;
    const early = await cache.lookup("k");
    t = 150;
    return early === 1 && cache.lookup("k") === undefined && cache.stats.expired === 1;
  });
  test("cache: the oldest entry is evicted past the size limit", () => {
    const cache = new QueryCache<number>(2);
    cache.store("a", Promise.resolve(1), 1000);
    cache.store("b", Promise.resolve(2), 1000);
    cache.store("c", Promise.resolve(3), 1000);
    return cache.size === 2 && cache.lookup("a") === undefined && cache.lookup("c") !== undefined;
  });
  test("cache: a request can refuse entries older than a maximum age", () => {
    let t = 0;
    const cache = new QueryCache<number>(10, () => t);
    cache.store("k", Promise.resolve(1), 10_000);
    t = 2000;
    const lenient = cache.lookup("k", { maxAgeMs: 5000 }) !== undefined;
    return lenient && cache.lookup("k", { maxAgeMs: 1000 }) === undefined;
  });

  test("session: a repeated query across turns is served from cache and uses no provider call", async () => {
    const provider = fakeProvider((p) => page(p.query));
    const { session, cache, pageCache } = makeSession(provider);
    await session.search({ query: "zorbex pricing" });
    const { session: second } = makeSession(provider, {}, { cache, pageCache });
    const out = await second.search({ query: "Pricing Zorbex" });
    return provider.calls.length === 1 && out.cached && second.stats.cacheHits === 1 && second.stats.upstream === 0;
  });
  test("session: fresh bypasses the cache and refreshes it", async () => {
    const provider = fakeProvider((p) => page(p.query));
    const { session, cache } = makeSession(provider);
    await session.search({ query: "zorbex pricing" });
    const { session: next } = makeSession(provider, {}, { cache });
    const out = await next.search({ query: "zorbex pricing", fresh: true });
    return provider.calls.length === 2 && !out.cached && cache.stats.bypasses === 1;
  });
  test("session: identical parallel queries in one turn make one provider call", async () => {
    const provider = fakeProvider((p) => page(p.query), 30);
    const { session } = makeSession(provider);
    await Promise.all([session.search({ query: "zorbex pricing" }), session.search({ query: "pricing zorbex" }), session.search({ query: "Zorbex Pricing" })]);
    return provider.calls.length === 1 && session.stats.deduped === 2;
  });
  test("session: queries that differ by negation, date or direction are all searched", async () => {
    const provider = fakeProvider((p) => page(p.query));
    const { session } = makeSession(provider);
    await Promise.all([
      session.search({ query: "zorbex pricing enterprise" }),
      session.search({ query: "zorbex pricing not enterprise" }),
      session.search({ query: "zorbex changes since 2026-11-24" }),
      session.search({ query: "zorbex changes since 2026-11-01" }),
    ]);
    return provider.calls.length === 4 && session.stats.deduped === 0;
  });
  test("session: parallel fan-out is bounded by the concurrency limit and faster than sequential", async () => {
    const provider = fakeProvider((p) => page(p.query), 60);
    const { session } = makeSession(provider, { SEARCH_CONCURRENCY: "3" });
    const started = Date.now();
    await Promise.all(["alpha", "bravo", "charlie", "delta", "echo"].map((n) => session.search({ query: `${n} pricing` })));
    const elapsed = Date.now() - started;
    return provider.peak === 3 && session.peakConcurrency === 3 && provider.calls.length === 5 && elapsed < 250;
  });
  test("session: the per-turn search budget stops runaway loops and tells the model to answer", async () => {
    const provider = fakeProvider((p) => page(p.query));
    const { session } = makeSession(provider, { SEARCH_MAX_PER_TURN: "2" });
    const registry = new Map();
    const outs = [];
    for (const n of ["alpha", "bravo", "charlie", "delta"]) outs.push(await runSearch(registry, { query: `${n} pricing` }, (p) => session.search(p)));
    return provider.calls.length === 2 && outs[2].error === "budget" && outs[3].error === "budget" && /answer with the evidence/i.test(outs[2].message ?? "") && session.stats.refused === 2;
  });
  test("session: cache hits and repeats do not use up the budget", async () => {
    const provider = fakeProvider((p) => page(p.query));
    const { session } = makeSession(provider, { SEARCH_MAX_PER_TURN: "1" });
    await session.search({ query: "alpha pricing" });
    await session.search({ query: "pricing alpha" });
    await session.search({ query: "Alpha Pricing" });
    return provider.calls.length === 1 && session.stats.refused === 0;
  });
  test("session: the deadline refuses further searches once time is used up", async () => {
    const provider = fakeProvider((p) => page(p.query), 80);
    const { session } = makeSession(provider, { SEARCH_DEADLINE_MS: "50", SEARCH_CONCURRENCY: "1" });
    await session.search({ query: "alpha pricing" }).catch(() => null);
    const out = await runSearch(new Map(), { query: "bravo pricing" }, (p) => session.search(p));
    return out.error === "deadline" && provider.calls.length === 1;
  });
  test("session: each request timeout is capped by the remaining deadline", async () => {
    const seen: number[] = [];
    const provider = fakeProvider((p) => page(p.query));
    const wrapped = Object.assign(async (p: Parameters<typeof provider>[0], t: number) => { seen.push(t); return provider(p, t); }, provider);
    const { session } = makeSession(wrapped as never, { SEARCH_DEADLINE_MS: "700", SEARCH_TIMEOUT_MS: "5000" });
    await session.search({ query: "alpha pricing" });
    return seen.length === 1 && seen[0] <= 700;
  });
  test("session: official pages are read within the extract budget and then served from cache", async () => {
    const provider = fakeProvider(() => [hit("https://zorbex.io/pricing", "Zorbex pricing page snippet that is long enough to keep.")]);
    let reads = 0;
    const { session } = makeSession(provider, { EXTRACT_MAX_PER_TURN: "1" }, { pageProvider: async () => { reads++; return "Zorbex Basic costs $6 per month"; } });
    const a = await session.page("https://zorbex.io/pricing");
    const b = await session.page("https://zorbex.io/pricing");
    const c = await session.page("https://other.example/pricing");
    return reads === 1 && a === b && c === null && session.stats.extracts === 1 && session.stats.extractCacheHits === 1;
  });
  test("session: a stale cache cannot hide a changed window", async () => {
    const provider = fakeProvider((p) => page(p.query));
    const { session } = makeSession(provider);
    await session.search({ query: "zorbex news", since: "2026-11-24" });
    await session.search({ query: "zorbex news", since: "2026-11-30" });
    return provider.calls.length === 2;
  });

  test("cost: the estimate follows tokens, searches and extracts using configured rates", () => {
    const rates = { inputUsdPerMTok: 1, outputUsdPerMTok: 2, searchUsd: 0.01, extractUsd: 0.005 };
    return estimateCostUsd({ inputTokens: 1_000_000, outputTokens: 500_000, upstreamSearches: 3, extracts: 2 }, rates) === 2.04;
  });
  test("session: time spent searching is measured", async () => {
    const provider = fakeProvider((p) => page(p.query), 40);
    const { session } = makeSession(provider);
    await Promise.all([session.search({ query: "alpha pricing" }), session.search({ query: "bravo pricing" })]);
    await sleep(1);
    return session.searchSpanMs >= 35 && session.stats.upstream === 2;
  });
}
