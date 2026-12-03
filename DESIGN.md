# Chronos: design

A chat agent whose only tool is web search and which remembers earlier conversations by date. It recalls what it said, checks what is true now, and reports only what the evidence supports.

```
question -> dates + memory (SQLite, FTS5, vectors) -> pre-search of remembered subjects -> one Gemini loop <-> web_search -> code checks -> stream
                                                                                           background: extract facts -> index
```

## Decisions and trade-offs

1. **One loop, one external tool.** No planner or sub-agents: each hop adds latency and a place to be wrong. Code bounds the model: 5 steps, 8 provider calls, a 25 s search deadline, all set in `.env`.
2. **Change questions are searched before the model runs.** The server already knows which subjects were remembered, so it searches each in parallel, preferring the host the earlier answer cited, and hands over the results. This saves a model round trip and makes sources less dependent on query wording. Cost: up to five searches the model might not have chosen. `PREFETCH_ENABLED=0` disables it.
3. **Search is a per-turn session.** Parallel lookups run under a limit of 4. Dedupe never merges across negations, dates or direction words. Cache keys hold the resolved date window, TTL follows volatility, and `fresh` bypasses the cache. Cost: the limit makes five lookups about twice as slow as unbounded, in exchange for staying inside rate limits.
4. **Judgements are code, not prompts.** Change detection returns CHANGED, UNCHANGED, DIFFERENCE_DETECTED or UNVERIFIED from compared values and effective-date timing. Each citation is checked against its own sentence (entity, value, billing period, date). Cost: text heuristics can err both ways.
5. **Web content is hostile by default.** In code: hidden text stripped; instruction-like sentences removed before caching, display or storage; links and opaque strings stripped from outgoing queries; unsourced links removed from answers; no tool sends or writes. Cost: patterns miss new phrasings and can drop pages that discuss prompts. The model can still be swayed in wording, but cannot act.
6. **Dated, append-only memory.** Facts are labelled source-matched or merely stated. A whole-day question gets a counted list of that day's questions, marked partial if it exceeds the token budget. Extraction runs from a SQLite job queue.
7. **Voice, files and languages stay in the browser or the existing loop.** Dictation and read-aloud use the Web Speech API: no key, no stored audio, no new tool. Dictation listens until the person stops it. A hands-free voice loop was built and removed, because a browser cannot reliably tell the assistant's voice from the user's. Pasted text and files (PDF text extracted on the server, no model call) are separate attachments, so memory lookup uses only the typed instruction. Gemini answers in the language of the message; the browser does speech in three tested languages (English, Hindi, Telugu), and no translation service is used. Browsers cannot detect a spoken language, so the microphone uses the chosen one. Cost: Chrome, Edge and Safari only, Chrome sends audio to Google, and read-aloud needs an installed voice.

## Rejected

A server-side voice pipeline; truncating long pastes; a vector or graph database (SQLite covers one user); letting the model decide "changed or not" (it says "unchanged" when it found nothing); an embedding-based query cache (merges "X" with "X not Y"); an LLM call per result for reranking or injection screening; Redis (one process).

## Measured

**Offline**: `npm run eval` runs 220 cases, no keys, covering citation and timing regressions, provider failure, conflicts, malicious pages, restart persistence, attachments, voice and languages. `npm run bench` (simulated provider, against the previous search layer): reworded repeat lookups 5 calls vs 0; 20 runaway lookups 20 calls vs 8; pages passing instructions to the model 5 of 5 vs 0 of 5.

**Live** (`npm run eval:live`, real Gemini and Tavily, 2 Dec 2026, before the pre-search): 10 of 11 pass. No-search answers take 1.1 to 2.2 s; change answers 8 to 14 s. Median first word 4.6 s (p90 10.7 s), 1.9 model calls and 1.5 searches per answer, about 10,000 input tokens, estimated $0.017 per answer. Consistency failed: three identical change questions agreed on prices 29% (one gave none), then 78% on a rerun, because runs write different queries and reach different sources. With the pre-search on, three identical runs agreed 90%, each making the same 4 searches and citing the same three or four vendor sites. One run per setting, and later runs can reuse the 5-minute cache, so it is encouraging but not conclusive.

## With another week

Repeat the consistency run across fresh sessions with the cache cleared; a 50-prompt eval to tune the similarity threshold (0.6) and budgets; persist the cache in SQLite; an optional classifier as a second injection layer; scheduled re-checks.
