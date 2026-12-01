const endpoint = "https://api.tavily.com/search";

export type SearchParams = {
  query: string;
  topic?: "general" | "news" | "finance";
  timeRange?: "day" | "week" | "month" | "year";
  domains?: string[];
  since?: string;
};

export type SearchHit = {
  title: string;
  url: string;
  content: string;
  publishedDate: string | null;
};

export type SearchOutcome = {
  hits: SearchHit[];
  retrievedAt: string;
  cached: boolean;
};

type Entry = { expires: number; value: Promise<SearchOutcome> };

const cache = new Map<string, Entry>();
const maxEntries = 200;

function ttlMs(params: SearchParams) {
  return params.topic === "news" || params.timeRange === "day" ? 5 * 60_000 : 30 * 60_000;
}

function keyOf(params: SearchParams) {
  return JSON.stringify({
    q: params.query.trim().toLowerCase(),
    t: params.topic ?? "general",
    r: params.timeRange ?? null,
    d: [...(params.domains ?? [])].sort(),
    s: params.since ?? null,
  });
}

async function fetchTavily(params: SearchParams): Promise<SearchOutcome> {
  const apiKey = process.env.TAVILY_API_KEY;
  if (!apiKey) throw new Error("TAVILY_API_KEY is not set");

  const body: Record<string, unknown> = {
    query: params.query,
    search_depth: "basic",
    max_results: 6,
    topic: params.topic ?? "general",
    include_answer: false,
  };
  if (params.timeRange) body.time_range = params.timeRange;
  if (params.since && /^\d{4}-\d{2}-\d{2}$/.test(params.since)) body.start_date = params.since;
  if (params.domains?.length) {
    body.include_domains = params.domains;
    body.include_domains_mode = "prefer";
  }

  const response = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    throw new Error(`Tavily returned ${response.status}`);
  }

  const data = (await response.json()) as {
    results?: Array<{ title?: string; url: string; content?: string; published_date?: string }>;
  };

  const hits = (data.results ?? []).map((item) => ({
    title: item.title ?? item.url,
    url: item.url,
    content: (item.content ?? "").slice(0, 700),
    publishedDate: item.published_date ?? null,
  }));

  return { hits, retrievedAt: new Date().toISOString(), cached: false };
}

export function searchWeb(params: SearchParams): Promise<SearchOutcome> {
  const key = keyOf(params);
  const now = Date.now();
  const existing = cache.get(key);

  if (existing && existing.expires > now) {
    return existing.value.then((outcome) => ({ ...outcome, cached: true }));
  }

  const value = fetchTavily(params);
  cache.set(key, { expires: now + ttlMs(params), value });
  value.catch(() => cache.delete(key));

  if (cache.size > maxEntries) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  return value;
}

const extractEndpoint = "https://api.tavily.com/extract";
const pageCache = new Map<string, { expires: number; value: Promise<string | null> }>();

export function pickExcerpt(raw: string, limit = 1800) {
  const lines = raw
    .replace(/\r/g, "")
    .split("\n")
    .map((l) => l.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean);
  const hot =
    /[$€£₹]\s?\d|\b\d[\d,.]*\s?(?:usd|eur|inr)\b|per\s+(?:month|year|user|seat|hour)|\/\s?(?:mo|month|yr|year)|\bv?\d+\.\d+(?:\.\d+)?\b|(?:january|february|march|april|may|june|july|august|september|october|november|december)\s+\d{1,2}?,?\s*\d{4}/i;
  const picked: string[] = [];
  let used = 0;
  let skipUntil = -1;
  for (let i = 0; i < lines.length && used < limit; i++) {
    if (i <= skipUntil || !hot.test(lines[i])) continue;
    const chunk = [lines[i - 1], lines[i], lines[i + 1]].filter(Boolean).join(" ").slice(0, 300);
    picked.push(chunk);
    used += chunk.length;
    skipUntil = i + 1;
  }
  return (picked.length ? picked.join(" | ") : lines.join(" ")).slice(0, limit);
}

export function fetchPage(url: string): Promise<string | null> {
  const now = Date.now();
  const cached = pageCache.get(url);
  if (cached && cached.expires > now) return cached.value;
  const value = (async () => {
    const apiKey = process.env.TAVILY_API_KEY;
    if (!apiKey) return null;
    try {
      const response = await fetch(extractEndpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify({ urls: [url], extract_depth: "basic" }),
        signal: AbortSignal.timeout(7000),
      });
      if (!response.ok) return null;
      const data = (await response.json()) as { results?: Array<{ raw_content?: string }> };
      const raw = data.results?.[0]?.raw_content;
      return raw ? pickExcerpt(raw) : null;
    } catch {
      return null;
    }
  })();
  pageCache.set(url, { expires: now + 30 * 60_000, value });
  value.then((v) => {
    if (v === null) pageCache.delete(url);
  });
  return value;
}
