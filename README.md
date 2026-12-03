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

## Pasting and voice

- Paste a long text (800+ characters or 10+ lines) and it becomes a card above the box. Click it to read it all, or remove it. Type an instruction next to it; the full text is sent, never cut. Limits: `ATTACHMENT_MAX_CHARS` (100000) and `ATTACHMENT_MAX_COUNT` (5), and the server refuses anything bigger.
- The microphone fills the box as you speak and never sends by itself. Stop with the button or Esc, edit, then send. Alt+Shift+M toggles it.
- The speaker under each reply reads it aloud with pause and stop. Nothing plays unless you press it, or switch on "Read new replies aloud".
- Uses the browser's built-in speech support: Chrome, Edge and Safari. Chrome sends dictation audio to Google's service, so it needs internet. Other browsers get a disabled mic with an explanation.

## Files and editing

The paperclip in the message box adds PDFs and plain-text files (txt, md, csv, json, code and similar); you can also drag them onto the box. PDF text is extracted on the server; scanned PDFs without a text layer and Word files are refused with a message (save Word files as PDF). Files become the same attachment cards as pasted text, with the same limits. Under each of your messages, Copy copies it and Edit loads it back into the box to send again as a new message.

## Try the memory

```
npm run seed
```

This adds three demo conversations (CRM shortlist on the last Monday, Postgres hosting on the last Tuesday, Node version on 3 Nov). Then ask in a new chat:

- "Last Monday we shortlisted five CRM tools for a small sales team. Did any of them change pricing or release a major feature since?"
- "What did I ask you on 3 November, and does your answer still hold today?"
- "Last Tuesday I asked about managed Postgres hosting. Have any of those prices moved since?"

## Checks

```
npm run typecheck
npm run eval
npm run eval:live
```

`npm run eval` runs 200 offline cases: dates, the four comparison states, change timing, citation checks (including earlier mismatches as regressions), search budget, deadline, concurrency and cache behaviour, provider failure, conflicting sources, missing memory, whole-day recall, malicious pages, and restart persistence. No API keys needed.

`npm run bench` compares the search layer before and after the latest changes with a simulated provider and writes `evals/LAST_BENCH.md`.

`npm run eval:live` needs the server running (`npm run dev` in another terminal) and a separate demo profile: run `npm run seed -- eval` first, so the test chats never touch your own history. It asks the real model 11 questions and writes `evals/LAST_RUN.md` with time to first word, answer time, model calls, search and cache counts, tokens, estimated cost and citation checks.

Limits (search budget, concurrency, deadlines, cache lifetimes) and cost rates are set in `.env`; see `.env.example`.

See `DESIGN.md` for how it works and why.
