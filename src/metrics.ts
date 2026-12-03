import { config } from "./config.js";
import type { SearchSession } from "./search/session.js";

export type CostInput = { inputTokens: number; outputTokens: number; upstreamSearches: number; extracts: number };

export function estimateCostUsd(input: CostInput, rates = config.cost) {
  const model = (input.inputTokens / 1_000_000) * rates.inputUsdPerMTok + (input.outputTokens / 1_000_000) * rates.outputUsdPerMTok;
  const web = input.upstreamSearches * rates.searchUsd + input.extracts * rates.extractUsd;
  return Number((model + web).toFixed(6));
}

export type TurnMetrics = {
  firstTokenMs: number | null;
  totalMs: number;
  steps: number;
  searches: number;
  compares: number;
  inputTokens: number;
  outputTokens: number;
  upstreamSearches: number;
  cacheHits: number;
  deduped: number;
  extracts: number;
  searchFailures: number;
  searchRefused: number;
  quarantined: number;
  searchSpanMs: number;
  estCostUsd: number;
};

export function buildMetrics(input: {
  firstTokenMs: number | null;
  totalMs: number;
  steps: number;
  compares: number;
  inputTokens: number;
  outputTokens: number;
  session: SearchSession;
}): TurnMetrics {
  const s = input.session.stats;
  return {
    firstTokenMs: input.firstTokenMs,
    totalMs: input.totalMs,
    steps: input.steps,
    searches: s.requested,
    compares: input.compares,
    inputTokens: input.inputTokens,
    outputTokens: input.outputTokens,
    upstreamSearches: s.upstream,
    cacheHits: s.cacheHits,
    deduped: s.deduped,
    extracts: s.extracts,
    searchFailures: s.failed,
    searchRefused: s.refused,
    quarantined: s.quarantined,
    searchSpanMs: input.session.searchSpanMs,
    estCostUsd: estimateCostUsd({ inputTokens: input.inputTokens, outputTokens: input.outputTokens, upstreamSearches: s.upstream, extracts: s.extracts }),
  };
}

export function unverifiedNotice(session: SearchSession) {
  const s = session.stats;
  const answered = s.cacheHits + s.deduped + Math.max(0, s.upstream - s.failed);
  if (s.requested === 0 || answered > 0) return null;
  if (s.failed > 0) return "Note: I could not reach the web search service, so this answer is not checked against current sources.";
  return "Note: I could not run the web search for this answer, so it is not checked against current sources.";
}
