# Chronos: design

A chat agent with one tool, web search, that remembers past conversations by date. It answers questions like "Last Tuesday I asked about Postgres hosting. Has pricing changed since?" by recalling what it said then, checking what is true now, and reporting only what the evidence supports.

## How it works

1. **One agent loop.** A single Gemini loop (Vercel AI SDK, at most 5 steps) with `web_search` (Tavily) as the only external tool. No planner, no sub-agents: each extra hop costs latency and adds a place to be wrong.
2. **Dated memory in SQLite.** Every message is stored with a timestamp. Concrete facts the agent stated (prices, versions, dates) become append-only claims, tagged as source-matched or merely stated. Nothing is edited, so "what did I say then?" always has an answer.
3. **Retrieval before the model call.** Dates in the question ("last Tuesday", "3 November") are resolved in the user's timezone. Date window, keyword (FTS5) and embedding search are merged by rank fusion and packed into a token budget. If nothing exists for a date, the prompt says so.
4. **Change detection is code.** An internal `compare_claim` tool returns one of four states: CHANGED (a change confirmed after the earlier answer), UNCHANGED, DIFFERENCE_DETECTED (values differ, effective date unknown or earlier than the earlier answer), UNVERIFIED. If another source still lists the old value, the sources are reported as conflicting.
5. **Evidence quality.** Official pages are ranked first, and the top official pricing or docs page is read in full inside the search step, not just its snippet. Each citation is checked against its own sentence (entity, value for that entity, billing period, source date). Failed citations are dropped and the answer says plainly that it could not confirm that statement.
6. **Speed.** Streaming, a cached search tool, background embedding and fact extraction from a SQLite job queue, and no search for questions that need none.
7. **Memory vs web.** Every value the model sees is labelled as coming from the earlier conversation or from a web source, and the answer says which.

## Rejected

- A vector database or graph store: SQLite with FTS5 and stored vectors is enough for one user's history and needs no extra service.
- Letting the model rewrite memory: updates can silently lose history.
- Letting the model judge "changed or not": it says "unchanged" when it found nothing.
- Planner and sub-agents, and a second model call to rerank results: more latency, little gain here.

## Measured

`npm run eval` runs offline cases for dates, comparison, citations, retrieval and the queue. `npm run eval:live` runs the real model and search and writes `evals/LAST_RUN.md` with answer time, model calls, searches, citation validity and run-to-run consistency.

## Limits

- Similarity threshold (0.6) is untuned. Citation checks are text heuristics; a comparison article naming two products in one sentence can pass.
- Free-tier Gemini limits can slow replies. Search results vary by query, so identical questions can still return different sources.

## With another week

- A larger live eval (about 50 prompts) to tune the threshold and token budget.
- Entity matching so "Neon Launch" and "Neon plan" are one subject.
- A fixed official-source check per subject for stable answers.
- Scheduled re-checks ("tell me if this changes") and real login for profiles.
