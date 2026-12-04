# Chronos: design

A chat agent with one tool, web search. It remembers past conversations by date, checks what is true now, and says only what the evidence supports.

```mermaid
flowchart LR
  Q["Question"] --> M["Dates + memory"]
  M --> P["Pre-search of<br/>remembered subjects"]
  P --> L["One Gemini loop"]
  L <--> S["web_search (Tavily)"]
  L --> C["Code checks<br/>citations, links"]
  C --> R["Streamed answer"]
```

More diagrams and the full stack: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Key decisions

1. **One loop, one tool.** No planner or sub-agents; each adds delay and a place to be wrong. Limits are in code: 5 steps, 8 provider calls, 25 s per search.
2. **Change questions are searched first.** The server knows what was remembered, so it searches those subjects before the model runs. Cost: a few searches the model might not have chosen.
3. **Search has a budget and a cache.** At most 4 lookups at a time, no merging of queries that differ in a negation, date or direction word, and cache keys include the date window.
4. **Judgements are code, not prompts.** "Changed", "unchanged", "difference found" or "unverified" comes from comparing values and dates. Each citation is checked against its own sentence.
5. **Web content is untrusted.** Hidden text and instruction-like sentences are removed. The agent can read the web but cannot send or write anything.
6. **Memory is dated and append-only.** Facts are marked as matched to a source or only stated by the user.
7. **Voice, files and languages stay simple.** Dictation uses the browser. PDFs, photos and pasted text are stored as attachments and searched by relevance. English, Hindi and Telugu are supported. Cost: Chrome, Edge and Safari only.

## Rejected

Vector database, letting the model decide "changed or not", an LLM call to rerank each result, Redis.

## Tested

- **Offline:** `npm run eval` runs 332 cases with no keys.
- **Live** (2 Dec 2026): 10 of 11 passed. Median first word 4.6 s, about $0.017 per answer. Three identical change questions agreed on prices 29% to 78% without the pre-search and 90% with it. One run per setting, so encouraging, not conclusive.

## With another week

Repeat the consistency run, tune the memory-match threshold, keep the cache across restarts, add scheduled re-checks.
