import { SearchError, type SearchHit, type SearchOutcome, type SearchParams } from "./types.js";

export type { SearchHit, SearchOutcome, SearchParams } from "./types.js";

const endpoint = "https://api.tavily.com/search";
const extractEndpoint = "https://api.tavily.com/extract";

const lastLogged = new Map<string, number>();
function logOnce(key: string, message: string) {
  const now = Date.now();
  if ((lastLogged.get(key) ?? 0) + 60_000 > now) return;
  lastLogged.set(key, now);
  console.error(message);
}

export function tavilyFailure(status: number, retryAfter: string | null = null) {
  if (status === 401 || status === 403) {
    return new SearchError("auth", "The web search service rejected its API key, so search is not working right now. Tell the user that current information could not be checked because of a search configuration problem. Do not guess current values.");
  }
  if (status === 432 || status === 433) {
    return new SearchError("quota", "The web search plan limit has been reached, so search is not working right now. Tell the user that current information could not be checked. Do not guess current values.");
  }
  if (status === 429) {
    const wait = Number(retryAfter);
    return new SearchError("rate_limited", `The web search service is rate limiting requests${Number.isFinite(wait) && wait > 0 ? ` (retry after ${Math.ceil(wait)} s)` : ""}. Tell the user that current information could not be checked right now. Do not guess current values.`);
  }
  return new SearchError("unavailable", `The web search service could not be reached (status ${status}). Do not guess current values; tell the user that current information could not be checked.`);
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function tavilyRequest(url: string, init: RequestInit, timeoutMs: number, doFetch: typeof fetch = fetch) {
  const deadline = Date.now() + timeoutMs;
  let attempt = 0;
  while (true) {
    attempt++;
    const left = deadline - Date.now();
    if (left <= 0) throw new SearchError("unavailable", "The web search service timed out. Do not guess current values; tell the user that current information could not be checked.");
    let response: Response;
    try {
      response = await doFetch(url, { ...init, signal: AbortSignal.timeout(left) });
    } catch (error) {
      if (attempt === 1 && deadline - Date.now() > 1500) {
        await sleep(300);
        continue;
      }
      const detail = error instanceof Error ? error.message.slice(0, 80) : "network error";
      throw new SearchError("unavailable", `The web search service could not be reached (${detail}). Do not guess current values; tell the user that current information could not be checked.`);
    }
    if (response.ok) return response;
    const failure = tavilyFailure(response.status, response.headers?.get?.("retry-after") ?? null);
    if (failure.code === "auth" || failure.code === "quota") {
      logOnce(failure.code, failure.code === "auth" ? `tavily: key rejected (${response.status}). Check TAVILY_API_KEY in .env.` : `tavily: plan limit reached (${response.status}).`);
      throw failure;
    }
    const retryable = failure.code === "rate_limited" || response.status >= 500;
    const waitMs = failure.code === "rate_limited" ? Math.min(2000, Number(response.headers?.get?.("retry-after") ?? 1) * 1000 || 1000) : 400;
    if (retryable && attempt === 1 && deadline - Date.now() > waitMs + 1500) {
      await sleep(waitMs);
      continue;
    }
    throw failure;
  }
}

export async function tavilySearch(params: SearchParams, timeoutMs: number): Promise<SearchOutcome> {
  const apiKey = process.env.TAVILY_API_KEY;
  if (!apiKey) throw new SearchError("auth", "Web search is not configured (no API key). Tell the user that current information could not be checked. Do not guess current values.");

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

  const response = await tavilyRequest(
    endpoint,
    { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` }, body: JSON.stringify(body) },
    timeoutMs,
  );

  const data = (await response.json()) as {
    results?: Array<{ title?: string; url: string; content?: string; published_date?: string }>;
  };

  const hits: SearchHit[] = (data.results ?? []).map((item) => ({
    title: item.title ?? item.url,
    url: item.url,
    content: (item.content ?? "").slice(0, 700),
    publishedDate: item.published_date ?? null,
  }));

  return { hits, retrievedAt: new Date().toISOString(), cached: false };
}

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

export async function tavilyExtract(url: string, timeoutMs: number): Promise<string | null> {
  const apiKey = process.env.TAVILY_API_KEY;
  if (!apiKey) return null;
  try {
    const response = await fetch(extractEndpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ urls: [url], extract_depth: "basic" }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return null;
    const data = (await response.json()) as { results?: Array<{ raw_content?: string }> };
    const raw = data.results?.[0]?.raw_content;
    return raw ? pickExcerpt(raw) : null;
  } catch {
    return null;
  }
}
