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

## Languages

Three languages are supported and tested: English, हिन्दी (Hindi) and తెలుగు (Telugu). The small selector next to the paperclip sets the language for the microphone, replies and read-aloud (Auto Detect or one of the three) and is remembered in your browser. Known limit: now and then the model slips a single word from another script into a reply (seen once in Telugu, with a Bengali word, and more often in Gujarati, which is why it was dropped). `npm run eval:lang` measures it.

- **Replies**: on Auto Detect they follow the language of each message, including mixed Telugu-English or Hindi-English, and switch when you switch. When you pick English, Hindi or Telugu, every reply is in that language only, even if you type in another. Product names, code and URLs stay as written.
- **Microphone**: browsers cannot detect which language is being spoken, so live dictation listens in the language you pick (en-IN, hi-IN or te-IN). On Auto Detect the audio is recorded and Gemini transcribes it when you stop (below).
- **Read-aloud** picks an installed voice for each sentence by its script (for example te-IN for Telugu). If your system has no voice for a language, that part is skipped with a message instead of being read in the wrong voice. Add voices in your system's speech settings.
- **Memory and dates** work across languages: questions like "గత వారం" or "पिछले हफ्ते" resolve to the right dates, and search over past chats uses meaning, so a question in Hindi can recall one asked in Telugu.

`npm run eval:lang` (server running, real keys) asks real questions in English, Telugu, Hindi, mixed language and with language switches, and writes `evals/LAST_LANG.md`.

### Auto microphone

Browsers cannot tell which language is being spoken, so the live dictation always listens in one chosen language. On **Auto**, the microphone instead records, and when you stop it the audio (converted to 16 kHz WAV in the browser) goes to `POST /api/transcribe`, where Gemini writes it in the language you spoke, each in its own script. Words therefore appear when you stop, not while you talk; choose English, Hindi or Telugu for live text. Recordings stop at 4 minutes, are limited to 10 MB and 12 a minute, and are not stored. If recording is unsupported, Auto falls back to live dictation in the browser's language. `TRANSCRIBE_MODEL` sets the model.

### Natural Telugu voice

Browser Telugu voices are often poor, so Telugu replies are read by Gemini speech instead (`POST /api/speak`, model `TTS_MODEL`, voice `TTS_VOICE`). It is a UI endpoint, not an agent tool, so web search is still the agent's only tool. English and Hindi stay on the device voice. The server caps each request at 600 characters, caches repeated sentences and allows 20 requests a minute. If the service fails or the browser blocks audio, that sentence falls back to the device voice and a notice is shown once. There is no setting for it in the app; set `TTS_ENABLED=0` to turn it off. Text sent for Telugu playback goes to Google, as chat text already does. It uses the free-tier Gemini quota.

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

`npm run eval` runs 256 offline cases: dates, the four comparison states, change timing, citation checks (including earlier mismatches as regressions), search budget, deadline, concurrency and cache behaviour, provider failure, conflicting sources, missing memory, whole-day recall, malicious pages, and restart persistence. No API keys needed.

`npm run bench` compares the search layer before and after the latest changes with a simulated provider and writes `evals/LAST_BENCH.md`.

`npm run eval:live` needs the server running (`npm run dev` in another terminal) and a separate demo profile: run `npm run seed -- eval` first, so the test chats never touch your own history. It asks the real model 11 questions and writes `evals/LAST_RUN.md` with time to first word, answer time, model calls, search and cache counts, tokens, estimated cost and citation checks.

Limits (search budget, concurrency, deadlines, cache lifetimes) and cost rates are set in `.env`; see `.env.example`.

See `DESIGN.md` for how it works and why.
