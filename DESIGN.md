# Chronos: design

A chat agent whose only tool is web search and which remembers earlier conversations by date. It recalls what it said, checks what is true now, and reports only what the evidence supports.

```mermaid
flowchart LR
  Q["Question"] --> M["Dates + memory<br/>(SQLite, FTS5, vectors)"]
  M --> P["Pre-search of<br/>remembered subjects"]
  P --> L["One Gemini loop"]
  L <--> S["web_search (Tavily)<br/>budget, dedupe, cache"]
  L --> C["Code checks<br/>citations, links"]
  C --> R["Streamed answer"]
  R -.-> B["Background: extract facts, index"]
```

Diagrams for every part (request flow, memory, search, safety, files, voice) and the full stack are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Decisions and trade-offs

1. **One loop, one external tool.** No planner or sub-agents: each hop adds latency and a place to be wrong. Code bounds the model: 5 steps, 8 provider calls, a 25 s search deadline, all set in `.env`.
2. **Change questions are searched before the model runs.** The server knows which subjects were remembered, so it searches each in parallel, preferring the host the earlier answer cited, and hands over the results. Cost: up to five searches the model might not have chosen. `PREFETCH_ENABLED=0` disables it.
3. **Search is a per-turn session.** Lookups run under a limit of 4. Dedupe never merges across negations, dates or direction words. Cache keys hold the resolved date window, and `fresh` bypasses the cache. Cost: five lookups take about twice as long as unbounded, in exchange for staying inside rate limits.
4. **Judgements are code, not prompts.** Change detection returns CHANGED, UNCHANGED, DIFFERENCE_DETECTED or UNVERIFIED from compared values and effective-date timing. Each citation is checked against its own sentence. Cost: text heuristics can err both ways.
5. **Web content is hostile by default.** Hidden text and instruction-like sentences are removed before caching, display or storage; links are stripped from outgoing queries; no tool sends or writes. Cost: patterns miss new phrasings. The model can be swayed in wording, but cannot act.
6. **Dated, append-only memory.** Facts are labelled source-matched or merely stated. A whole-day question gets a counted list of that day's questions, marked partial if it exceeds the token budget.
7. **Voice, files and languages stay in the browser or the existing loop.** Dictation and read-aloud use the Web Speech API: no key, no stored audio. A hands-free voice loop was built and removed, because a browser cannot reliably tell the assistant's voice from the user's. Pasted text, files, photos and scanned PDFs become separate attachments: text and PDF text layers are read without a model call, photos and scans are read by Gemini, and each is stored in its own table and searched by relevance within a character budget on each turn. Gemini answers in the language of the message (or the fixed setting); English, Hindi and Telugu are supported, with no translation service. Browsers cannot detect a spoken language, so live dictation uses the chosen one, and Auto records, cuts phrases at pauses and has Gemini transcribe each one. Natural read-aloud is optional: Gemini for Telugu, or Sarvam (separate service, free starter credits only) for all three, with fallback to the device voice. Cost: Chrome, Edge and Safari only, and the model sometimes slips a word from another script into a reply.

## Rejected

A server-side voice pipeline as the default; truncating long pastes; a vector or graph database; letting the model decide "changed or not"; an embedding-based query cache; an LLM call per result for reranking; Redis.

## Measured

**Offline**: `npm run eval` runs 332 cases with no keys, covering citation and timing regressions, provider failure, malicious pages, restart persistence, attachments, voice and languages.

**Live** (`npm run eval:live`, real Gemini and Tavily, 2 Dec 2026): 10 of 11 passed. Median first word 4.6 s, about $0.017 per answer. Consistency failed: three identical change questions agreed on prices 29% to 78%, because runs wrote different queries. With the pre-search on, three runs agreed 90%. One run per setting, so encouraging but not conclusive. `npm run eval:lang` passed 9 of 9 on its last run (English, Telugu, Hindi, mixed, switching, memory across languages).

## With another week

Repeat the consistency run with the cache cleared; tune the similarity threshold (0.6) with a 50-prompt eval; persist the cache; scheduled re-checks.
