import { config, type SearchConfig } from "../config.js";
import { checkDomains, cleanText, looksLikeInjection, quarantine, sanitizeQuery } from "../safety.js";
import { tavilyExtract, tavilySearch } from "../tools/search.js";
import { SearchError, type SearchOutcome, type SearchParams } from "../tools/types.js";
import { QueryCache, cacheKey, ttlFor } from "./cache.js";
import { Limiter } from "./limiter.js";
import { resolveWindow } from "./window.js";

export type SessionStats = {
  requested: number;
  upstream: number;
  cacheHits: number;
  deduped: number;
  failed: number;
  refused: number;
  extracts: number;
  extractCacheHits: number;
  quarantined: number;
  errorCode: string | null;
  firstStartMs: number | null;
  lastEndMs: number | null;
};

export type SessionDeps = {
  provider: (params: SearchParams, timeoutMs: number) => Promise<SearchOutcome>;
  pageProvider: (url: string, timeoutMs: number) => Promise<string | null>;
  cache: QueryCache<SearchOutcome>;
  pageCache: QueryCache<string | null>;
  clock?: () => number;
  now?: () => Date;
};

export function sanitizeOutcome(outcome: SearchOutcome): SearchOutcome {
  let quarantined = 0;
  const hits = outcome.hits.flatMap((hit) => {
    const title = cleanText(hit.title);
    if (looksLikeInjection(title)) {
      quarantined++;
      return [];
    }
    const body = quarantine(hit.content);
    quarantined += body.removed;
    if (body.removed > 0 && body.text.length < 40) {
      quarantined++;
      return [];
    }
    return [{ ...hit, title, content: body.text }];
  });
  return { ...outcome, hits, quarantined };
}

export class SearchSession {
  readonly stats: SessionStats = {
    requested: 0,
    upstream: 0,
    cacheHits: 0,
    deduped: 0,
    failed: 0,
    refused: 0,
    extracts: 0,
    extractCacheHits: 0,
    quarantined: 0,
    errorCode: null,
    firstStartMs: null,
    lastEndMs: null,
  };
  private readonly limiter: Limiter;
  private readonly seen = new Map<string, Promise<SearchOutcome>>();
  private deadlineAt: number | null = null;
  private readonly clock: () => number;
  private readonly nowFn: () => Date;

  constructor(
    private readonly options: SearchConfig,
    private readonly deps: SessionDeps,
  ) {
    this.limiter = new Limiter(options.concurrency);
    this.clock = deps.clock ?? Date.now;
    this.nowFn = deps.now ?? (() => new Date());
  }

  get peakConcurrency() {
    return this.limiter.peak;
  }

  get searchSpanMs() {
    const { firstStartMs, lastEndMs } = this.stats;
    return firstStartMs === null || lastEndMs === null ? 0 : lastEndMs - firstStartMs;
  }

  async search(input: SearchParams): Promise<SearchOutcome> {
    this.stats.requested++;
    const cleaned = sanitizeQuery(input.query);
    const problem = cleaned.problem ?? checkDomains(input.domains);
    if (problem) {
      this.stats.refused++;
      console.log(`search refused (invalid): ${problem} | ${input.query.slice(0, 80)}`);
      throw new SearchError("invalid", `Search refused: ${problem}. Write a short plain-text query of a few words.`);
    }
    const params: SearchParams = { ...input, query: cleaned.query };

    const now = this.nowFn();
    const window = resolveWindow(params, now);
    const key = cacheKey(params, window);

    const repeated = this.seen.get(key);
    if (repeated) {
      this.stats.deduped++;
      return repeated.then((outcome) => ({ ...outcome, cached: true }));
    }

    const cached = this.deps.cache.lookup(key, { bypass: params.fresh });
    if (cached) {
      this.stats.cacheHits++;
      const shared = cached.then((outcome) => ({ ...outcome, cached: true }));
      this.seen.set(key, shared);
      const outcome = await shared;
      this.stats.quarantined += outcome.quarantined ?? 0;
      return outcome;
    }

    if (this.stats.upstream >= this.options.maxPerTurn) {
      this.stats.refused++;
      console.log(`search refused (budget): ${params.query.slice(0, 80)}`);
      throw new SearchError("budget", `Search budget of ${this.options.maxPerTurn} lookups for this answer is used up. Answer with the evidence already retrieved and say what could not be checked.`);
    }
    this.deadlineAt ??= this.clock() + this.options.deadlineMs;
    if (this.deadlineAt - this.clock() <= 0) {
      this.stats.refused++;
      throw new SearchError("deadline", "The time allowed for searching on this answer is used up. Answer with the evidence already retrieved and say what could not be checked.");
    }
    this.stats.upstream++;

    const call = this.limiter.run(async () => {
      const left = (this.deadlineAt as number) - this.clock();
      if (left <= 0) throw new SearchError("deadline", "The time allowed for searching on this answer is used up. Answer with the evidence already retrieved and say what could not be checked.");
      const started = this.clock();
      this.stats.firstStartMs ??= started;
      try {
        const raw = await this.deps.provider(params, Math.min(this.options.requestTimeoutMs, left));
        return sanitizeOutcome(raw);
      } catch (error) {
        this.stats.failed++;
        if (error instanceof SearchError) {
          this.stats.errorCode = error.code;
          throw error;
        }
        const detail = error instanceof Error ? error.message.slice(0, 80) : "unknown error";
        throw new SearchError("unavailable", `The web search service could not be reached (${detail}). Do not guess current values; tell the user that current information could not be checked.`);
      } finally {
        this.stats.lastEndMs = this.clock();
      }
    });

    this.seen.set(key, call);
    this.deps.cache.store(key, call, ttlFor(params, now, this.options));
    const outcome = await call;
    this.stats.quarantined += outcome.quarantined ?? 0;
    return outcome;
  }

  async page(url: string): Promise<string | null> {
    const cached = this.deps.pageCache.lookup(url);
    if (cached) {
      this.stats.extractCacheHits++;
      return cached;
    }
    if (this.stats.extracts >= this.options.maxExtractsPerTurn) return null;
    const left = this.deadlineAt === null ? this.options.extractTimeoutMs : this.deadlineAt - this.clock();
    if (left < 1000) return null;
    this.stats.extracts++;
    const value = this.limiter
      .run(() => this.deps.pageProvider(url, Math.min(this.options.extractTimeoutMs, left)))
      .then((raw) => (raw === null ? null : quarantine(raw).text || null))
      .catch(() => null);
    this.deps.pageCache.store(url, value, this.options.ttlStableMs);
    value.then((text) => {
      if (text === null) this.deps.pageCache.delete(url);
    });
    return value;
  }
}

export const sharedCaches = {
  search: new QueryCache<SearchOutcome>(config.search.cacheMaxEntries),
  pages: new QueryCache<string | null>(config.search.cacheMaxEntries),
};

export function createSession(now: () => Date = () => new Date()) {
  return new SearchSession(config.search, {
    provider: tavilySearch,
    pageProvider: tavilyExtract,
    cache: sharedCaches.search,
    pageCache: sharedCaches.pages,
    now,
  });
}
