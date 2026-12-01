# Chronos

A chat agent with web search (Tavily) and dated memory of earlier conversations. It can answer questions like "What did I ask on 3 November? Is that still correct?" and report, per fact, whether it changed.

## Run it

```
npm install
cp .env.example .env
npm run dev
```

Open http://localhost:3000.

Put your keys in `.env`:

- `GOOGLE_GENERATIVE_AI_API_KEY`: Gemini (free tier works)
- `TAVILY_API_KEY`: web search

Everything else in `.env.example` is optional. Requires Node 20 or newer.

## Try the memory

```
npm run seed
```

This adds three demo conversations (CRM shortlist on the last Monday, Postgres hosting on the last Tuesday, Node version on 3 Nov). Then ask in a new chat:

- "On Monday we shortlisted 5 CRM tools for a 20-person sales team. Has any of them changed pricing or shipped something big since?"
- "What did I ask you on 3 November? Is your answer still correct today?"
- "Last Tuesday I asked you about Postgres hosting. Has any pricing changed since then?"

## Checks

```
npm run typecheck
npm run eval
npm run eval:live
```

`npm run eval` runs 59 offline cases (dates, the four comparison states, change timing, citation checks, source ids under parallel search, official-source reading, retrieval, job queue). No API keys needed.

`npm run eval:live` needs the server running (`npm run dev` in another terminal) and `npm run seed` done first. It asks the real model 11 questions and writes `evals/LAST_RUN.md` with answer time, model calls, searches and citation checks.

See `DESIGN.md` for how it works and why.
