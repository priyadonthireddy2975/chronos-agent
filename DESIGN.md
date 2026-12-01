# Chronos: design

Chronos is a chat agent with one external tool, web search. It remembers earlier conversations by date, so it can answer questions such as "Last Tuesday I asked about Postgres hosting. Has any pricing changed since?" without guessing.

## How it works

1. **One agent loop.** A single Gemini call loop (Vercel AI SDK `streamText`, up to 5 steps) with `web_search` (Tavily) as the only external tool. There is no planner and no multi-agent graph: each extra hop adds latency and a place to be wrong. The prompt carries today's date and the user's timezone.
2. **Memory is plain SQLite.** Every message is stored with a UTC timestamp. Concrete facts the agent stated (price, version, date) are stored as append-only claims. A claim is never edited or deleted, so the history of what was said survives.
3. **Retrieval before the model call.** The user's message is parsed for dates in their timezone ("last Tuesday", "3 November", "last week"). Retrieval combines the date window, "last conversation" lookups, FTS5 keyword search and embedding search, merged with reciprocal rank fusion. Whole question-and-answer pairs are added until a token budget (default 1500) is full. If nothing was saved for a requested date, the prompt says so explicitly.
4. **Change detection is code, not prose.** An internal `compare_claim` tool takes a remembered fact, the current value, its source and the date the source says the change took effect. Code returns one of four states: CHANGED (a change confirmed after the earlier answer), UNCHANGED (comparable values match), DIFFERENCE_DETECTED (values differ but a change inside the period is not confirmed: the date is unknown, or earlier than the earlier answer), UNVERIFIED (not enough evidence, or the values are not comparable: other currency, other billing period). The source must pass the same entity and value checks as a citation, and an official site is preferred over a third-party article.
5. **Slow work is off the request path.** Embedding and claim extraction run from a SQLite job queue with retries, backoff and crash recovery. The reply streams first, and memory is updated afterwards.
6. **Dated searches.** Searches for "what is new" use a `since` date, results are flagged if they are dated on or after it, and a release is only reported with such a date.
7. **Claim-level citation validation.** After the answer, every citation is checked against its own sentence with no extra model call: the leading entity must appear in the source; each number must be stated for that entity in the same sentence; the billing period must not conflict; a source older than the period cannot confirm "announced or launched since"; a non-numeric claim must be discussed by the source. Entity names come from what the agent searched and remembered in the turn, not from a list. Failed citations are removed, the reason is written to the developer log, and the answer says in plain words that it could not confirm that statement. Source ids are assigned in one synchronous step per result, so parallel searches cannot collide; this is tested. The page lists only cited sources, renumbered in order of first use.
7b. **Memory versus web.** Every value handed to the model is labelled with its origin: earlier conversation (and whether it matched a source at the time) or web search. The prompt requires the answer to say which is which.
8. **Conversations and profiles.** Chats persist and can be reopened. A profile name (header `x-profile`) separates memory per person. It is a local namespace, not authentication.

## Why these choices

- Speed: one model, low thinking level, a cached search tool, streamed output, and background memory writes.
- Correctness: dates are resolved deterministically, verdicts come from code, and the answer is grounded in dated records.
- Memory is context, not instructions: past messages are fenced in the prompt and labelled as what was said at the time, not confirmed truth.

## What I rejected

- **A vector database or graph store.** For one user's chat history SQLite with FTS5 and stored vectors is enough, and it needs no extra service.
- **Letting the model rewrite memory.** An update/delete step can silently lose information. Append-only claims keep history and make "what changed" answerable.
- **Having the model judge "changed or not".** It tends to say "unchanged" when it found nothing. The comparison is code with an explicit UNVERIFIED state.
- **A planner or sub-agents.** More latency and failure modes for a one-tool agent.
- **Reranking search results with a second model call.** Not worth the latency here.

## Limits (honest)

- The embedding similarity threshold (0.6) is a starting value and is not tuned on real data.
- `npm run eval` is offline and deterministic (dates, comparison, retrieval, queue, citations). It does not measure answer quality against a live model.
- The citation check is a text heuristic. It can be fooled by a comparison article that names both entities in one sentence, and it misses a source that names the right entity but states something different without numbers.
- Verifying each part of an earlier answer, and separating releases from LTS and end of life, is enforced by prompt rules, not code.
- Claim extraction relies on the model, then checks that each value appears in the answer and, where possible, in the cited snippet.
- Free-tier Gemini limits can slow or block replies under load.

## With another week

- A live eval set (about 50 prompts) scored on recall, verdict correctness and latency, used to tune the similarity threshold and the token budget.
- Entity-level matching so "Neon Launch" and "Neon plan" are the same subject across turns.
- Source-quality weighting (official pricing pages first) and fetching the page, not just the snippet, for price claims.
- Scheduled re-checks: "tell me if this changes".
- Real authentication for profiles, and a streaming-friendly markdown renderer.
