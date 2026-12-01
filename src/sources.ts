export type Source = {
  id: number;
  title: string;
  url: string;
  publishedDate: string | null;
  snippet: string;
};

export type Hit = { title: string; url: string; content: string; publishedDate: string | null };

export function registerHit(registry: Map<string, Source>, hit: Hit) {
  let source = registry.get(hit.url);
  if (!source) {
    source = { id: registry.size + 1, title: hit.title, url: hit.url, publishedDate: hit.publishedDate, snippet: "" };
    registry.set(hit.url, source);
  }
  if (hit.content && !source.snippet.includes(hit.content)) {
    source.snippet = `${source.snippet} ${hit.content}`.trim().slice(0, 3600);
  }
  return source;
}

export function officialScore(url: string, tokens: string[]) {
  let host = "";
  let path = "";
  try {
    const parsed = new URL(url);
    host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    path = parsed.pathname.toLowerCase();
  } catch {
    return 0;
  }
  const labels = host.split(".").slice(0, -1);
  const hostMatch = tokens.some((t) => t.length >= 3 && labels.some((l) => l.includes(t) || (l.length >= 4 && t.includes(l))));
  if (!hostMatch) return 0;
  return /pricing|plans?|billing|docs|changelog|releases?|news|blog|announce/.test(path) ? 3 : 2;
}
