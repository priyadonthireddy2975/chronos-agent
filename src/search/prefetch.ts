import { runSearch } from "../agent/searchTool.js";
import type { ClaimRow } from "../memory/db.js";
import type { Source } from "../sources.js";
import type { SearchParams } from "../tools/types.js";
import { localizedChangeCue } from "../lang.js";
import { normalizeQuery } from "./normalize.js";
import type { SearchSession } from "./session.js";

const englishChangeCue =
  /\b(chang(?:e|ed|es|ing)|since|still|updated?|anything new|moved|differs?|different|correct|outdated|up to date)\b/i;

export const changeCue = { test: (text: string) => englishChangeCue.test(text) || localizedChangeCue(text) };

export type PlannedQuery = { query: string; domains?: string[] };

function hostOf(url: string | null) {
  if (!url) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return null;
  }
}

export function planQueries(claims: ClaimRow[], max: number): PlannedQuery[] {
  const seenGroups = new Set<string>();
  const seenQueries = new Set<string>();
  const planned: PlannedQuery[] = [];
  for (const claim of claims) {
    if (planned.length >= max) break;
    const host = hostOf(claim.source_url);
    const group = host ?? (claim.subject.toLowerCase().match(/[a-z0-9]{3,}/)?.[0] ?? claim.subject.toLowerCase());
    if (seenGroups.has(group)) continue;
    const query = `${claim.subject} ${claim.attribute}`.replace(/\s+/g, " ").trim();
    const canonical = normalizeQuery(query).canonical;
    if (!canonical || seenQueries.has(canonical)) continue;
    seenGroups.add(group);
    seenQueries.add(canonical);
    planned.push(host ? { query, domains: [host] } : { query });
  }
  return planned;
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}...` : text);

export async function prefetchEvidence(input: {
  claims: ClaimRow[];
  question: string;
  session: SearchSession;
  registry: Map<string, Source>;
  known: Set<string>;
  max: number;
  deadlineMs?: number;
}) {
  if (input.max <= 0 || !input.claims.length || !changeCue.test(input.question)) return null;
  const planned = planQueries(input.claims, input.max);
  if (!planned.length) return null;

  const deadlineMs = input.deadlineMs ?? 4000;
  const late = { results: [] as never[], error: "timed out" } as unknown as Awaited<ReturnType<typeof runSearch>>;
  const outcomes = await Promise.all(
    planned.map((p) => {
      const params: SearchParams = { query: p.query, domains: p.domains };
      const run = runSearch(input.registry, params, (x) => input.session.search(x), input.known, (url) => input.session.page(url));
      return Promise.race([run, new Promise<typeof late>((resolve) => setTimeout(() => resolve(late), deadlineMs))]);
    }),
  );

  const lines: string[] = [];
  let total = 0;
  outcomes.forEach((outcome, index) => {
    if (outcome.error) return;
    lines.push(`Search "${planned[index].query}":`);
    for (const r of outcome.results.slice(0, 3)) {
      const line = `[${r.id}]${r.official ? " (official site)" : ""} ${r.title} <${r.url}>${r.publishedDate ? ` published ${r.publishedDate}` : ""}: ${clip(r.snippet, r.official ? 900 : 350)}`;
      if (total + line.length > 7000) return;
      total += line.length;
      lines.push(line);
    }
  });
  const answered = outcomes.filter((o) => !o.error).length;
  return { text: lines.length ? lines.join("\n") : "", queries: planned.length, answered };
}
