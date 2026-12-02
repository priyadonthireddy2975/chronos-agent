# Chronos: design

A chat agent whose only tool is web search and which remembers earlier conversations by date. It recalls what it said, checks what is true now, and reports only what the evidence supports.

```
question -> dates + memory (SQLite, FTS5, vectors) -> one Gemini loop <-> web_search session -> code checks -> stream
                                                                          background: extract facts -> index
```

## Decisions and trade-offs

1. **One loop, one external tool.** No planner or sub-agents: each hop adds latency and a place to be wrong. The model picks queries, so code bounds it: 5 steps, 6 provider calls and a 25 s search deadline, all set in `.env`.
2. **Search is a per-turn session.** Parallel lookups run under a concurrency limit of 4. Dedupe normalises queries but never across negations, dates or direction words ("from A to B" is not "from B to A"). Cache keys hold the resolved date window, so "this week" is never served next week; TTL follows volatility and `fresh` bypasses the cache. Cost: the limit makes five parallel lookups about twice as slow as unbounded, in exchange for staying inside provider rate limits.
3. **Judgements are code, not prompts.** Change detection returns CHANGED, UNCHANGED, DIFFERENCE_DETECTED or UNVERIFIED from compared values and effective-date timing. Each citation is checked against its own sentence (entity, value, billing period, source date). Cost: these are text heuristics and can err both ways.
4. **Web content is hostile by default.** In code, not wording: hidden and zero-width text is stripped; instruction-like sentences are removed before results are cached, shown to the model or stored; queries carrying URLs or long opaque strings are refused; answer links that came from no source are removed; no tool sends or writes anything. Cost: patterns miss new phrasings and can drop pages that discuss prompts. The model can still be swayed in wording, but it cannot act.
5. **Dated, append-only memory.** Facts become claims labelled source-matched or merely stated, so memory and web values stay distinct. Extraction runs from a SQLite job queue off the request path.

## Rejected

Vector or graph database (SQLite covers one user); letting the model decide "changed or not" (it says "unchanged" when it found nothing); an embedding-based query cache (merges "X" with "X not Y"); an LLM call per result for reranking or injection screening (latency for modest gain); Redis (one process; the cost is a cold cache after restart).

## Measured

`npm run eval`: 143 offline cases, no keys. They include earlier citation mismatches and temporal misclassifications as regressions, provider failure and timeout, conflicting sources, missing memory, malicious pages and restart persistence. `npm run bench` (simulated 120 ms provider; before is the previous search layer):

| Scenario | Before | After |
|---|---|---|
| Five lookups, wall time | 122 ms (unbounded) | 254 ms (limit 4) |
| Eight queries, three reworded | 7 calls | 5 calls |
| Same lookups reworded next turn | 5 calls | 0 calls |
| 20 runaway lookups | 20 calls | 6 calls |
| Pages passing instructions to the model | 5 of 5 | 0 of 5 |

Time to first token, tokens, cache hits and estimated cost per answer come from `npm run eval:live`; I have not recorded them here yet. Cost rates are estimates set in `.env`.

## With another week

A 50-prompt live eval to tune the similarity threshold (0.6, untuned) and budgets; persist the cache in SQLite; resolve each subject's official domain once; an optional classifier as a second injection layer; scheduled re-checks.
