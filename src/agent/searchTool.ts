import { searchWeb, type SearchParams } from "../tools/search.js";
import { officialScore, registerHit, type Source } from "../sources.js";
import { subjectTokens } from "../text.js";

export async function runSearch(
  registry: Map<string, Source>,
  params: SearchParams,
  search: typeof searchWeb = searchWeb,
  known?: Set<string>,
) {
  const outcome = await search(params);
  const tokens = subjectTokens(params.query);
  if (known) for (const t of tokens) known.add(t);
  const ordered = outcome.hits
    .map((hit, index) => ({ hit, index, score: officialScore(hit.url, tokens) }))
    .sort((a, b) => b.score - a.score || a.index - b.index);
  const results = ordered.map(({ hit, score }) => {
    const source = registerHit(registry, hit);
    const published = hit.publishedDate ? Date.parse(hit.publishedDate) : NaN;
    const onOrAfterSince = params.since && !Number.isNaN(published) ? published >= Date.parse(params.since) : null;
    return {
      id: source.id,
      title: hit.title,
      url: hit.url,
      publishedDate: hit.publishedDate,
      official: score >= 2,
      on_or_after_since: onOrAfterSince,
      snippet: hit.content,
    };
  });
  return { retrievedAt: outcome.retrievedAt, results };
}
