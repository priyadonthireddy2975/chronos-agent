# Chronos

A chat agent with web search (Tavily) and dated memory of earlier conversations. It can answer questions like "What did I ask on 3 November? Is that still correct?" and report, per fact, whether it changed.

For how it works, see [DESIGN.md](DESIGN.md) (one page of decisions and trade-offs) and [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) (architecture, flow diagrams, stack and repository map).

## Run it

```
npm install
cp .env.example .env
npm run dev
```

Open http://localhost:3000.

Put your keys in `.env`:

- `npm run doctor` checks the Gemini, Groq and Tavily keys, the speech model and the server address, and prints PASS/FAIL for each (`--search` also runs one real search). It makes live calls, so it needs internet.
- `SARVAM_API_KEY` (optional): reads English, Hindi and Telugu answers aloud with Sarvam's voice instead of the device voice. Sarvam is a separate service: new accounts get free starter credits, then it is pay-as-you-go (about ₹30 per 10,000 characters for the default `bulbul:v3`), so check current pricing on their site. `SARVAM_TTS_MODEL` (default `bulbul:v3`) and `SARVAM_SPEAKER` (default `shubh`) pick the voice. Without the key nothing changes.
- `HOST`: the server listens on this computer only (`127.0.0.1`). Set `HOST=0.0.0.0` to let other devices on your network open it; anyone who can reach it can use your API keys and read stored memory.
- `GROQ_API_KEY`: Groq (chat and microphone transcription; free tier works). `LLM_PROVIDER` picks the provider: Groq when `GROQ_API_KEY` is set, otherwise Gemini.
- `GOOGLE_GENERATIVE_AI_API_KEY`: Gemini, optional when using Groq. With it set you also get memory embeddings and the natural Telugu voice
- `TAVILY_API_KEY`: web search

Everything else in `.env.example` is optional. Requires Node 20 or newer.

## Pasting and voice

- Paste a long text (800+ characters or 10+ lines) and it becomes a card above the box. Click it to read it all, or remove it. Type an instruction next to it. The full text is stored on the server, and each message sends the model only the parts that fit `ATTACHMENT_CONTEXT_CHARS` (24000), chosen by relevance to what you ask, so later questions about earlier documents still work. Limits: `ATTACHMENT_MAX_CHARS` (100000) and `ATTACHMENT_MAX_COUNT` (5), and the server refuses anything bigger.
- The microphone fills the box as you speak and never sends by itself. Stop with the button or Esc, edit, then send. Alt+Shift+M toggles it.
- The speaker under each reply reads it aloud with pause and stop. Nothing plays unless you press it, or switch on "Read new replies aloud".
- Uses the browser's built-in speech support: Chrome, Edge and Safari. Chrome sends dictation audio to Google's service, so it needs internet. Other browsers get a disabled mic with an explanation.

## Files and editing

The paperclip in the message box adds PDFs, photos (PNG, JPEG, WebP, HEIC; Gemini reads the text in English, Hindi or Telugu, including handwriting and forms; `IMAGE_MAX_BYTES`, default 10 MB) and plain-text files (txt, md, csv, json, code and similar); you can also drag them onto the box. PDF text is extracted on the server. Scanned or photographed PDFs with no text layer are read by Gemini instead (up to 14 MB; slower, one Gemini call, and a very long scan may be cut off). Word files are refused with a message (save them as PDF). Files become the same attachment cards as pasted text, with the same limits. Under each of your messages, Copy copies it and Edit loads it back into the box to send again as a new message.

## Languages

Three languages are supported and tested: English, हिन्दी (Hindi) and తెలుగు (Telugu). The small selector next to the paperclip sets the language for the microphone, replies and read-aloud (Auto Detect or one of the three) and is remembered in your browser. Known limit: now and then the model slips a single word from another script into a reply (seen once in Telugu, with a Bengali word, and more often in Gujarati, which is why it was dropped). `npm run eval:lang` measures it.

- **Replies**: on Auto Detect they follow the language of each message, including mixed Telugu-English or Hindi-English, and switch when you switch. When you pick English, Hindi or Telugu, every reply is in that language only, even if you type in another. Product names, code and URLs stay as written.
- **Microphone**: browsers cannot detect which language is being spoken, so live dictation listens in the language you pick (en-IN, hi-IN or te-IN). On Auto Detect the audio is recorded and Gemini transcribes it when you stop (below).
- **Read-aloud** picks an installed voice for each sentence by its script (for example te-IN for Telugu). If your system has no voice for a language, that part is skipped with a message instead of being read in the wrong voice. Add voices in your system's speech settings.
- **Memory and dates** work across languages: questions like "గత వారం" or "पिछले हफ्ते" resolve to the right dates, and search over past chats uses meaning, so a question in Hindi can recall one asked in Telugu.

`npm run eval:lang` (server running, real keys) asks real questions in English, Telugu, Hindi, mixed language and with language switches, and writes `evals/LAST_LANG.md`.

### Speed

A reply starts after memory lookup, an optional pre-search for change questions, and the model's first tokens. The page shows "Thinking…" at once. Embedding lookups are skipped when there is nothing stored to compare against and give up after 2.5 s, and the pre-search is abandoned after `PREFETCH_DEADLINE_MS` (4 s) so it can never hold the answer. Each reply logs `memoryMs`, `prefetchMs` and `firstTokenMs` in the server console to show where the time went. The pre-search runs only when a question uses an explicit change word (changed, since, still, updated, outdated; बदल, అప్డేట్/మార, ఇంకా), not for everyday words like now, today or latest, which the model can search for itself. `GEMINI_THINKING=auto` (the default) thinks minimally unless fresh evidence was fetched; fixed levels are `minimal`, `low`, `medium` and `high`. Model calls retry once, not three times, so a rate limit is reported quickly. Background memory jobs (embeddings and fact extraction) wait until the chat has been quiet for `BACKGROUND_IDLE_MS` (15 s) so they never compete with the next question for the free-tier limit of about 15 Gemini requests a minute. Timings: the server prints `transcribe`, `speak` and `metrics` lines, and the browser console prints how long the last words and the first reply word took. Using a flash-lite `GEMINI_MODEL` is faster still, at some cost in answer quality.

### Auto microphone

Browsers cannot tell which language is being spoken, so live dictation listens in one chosen language. On **Auto Detect** the microphone records raw audio in the browser, shows a live waveform, and cuts it into phrases at each short pause (or at a brief dip in long speech). Each phrase (16 kHz WAV, sent as soon as you pause) goes to `POST /api/transcribe`, where Gemini writes it in the language you spoke, each in its own script, so the text appears while you are still talking and only the last phrase waits after you stop. Phrases are shown in spoken order, and each is detected separately, so you can switch language mid-way. While recording you have two choices: tap the microphone to stop and edit before sending, or tap the send arrow, which stops the microphone, waits for the last words and sends in one tap (this also works with live dictation in a chosen language). Recordings stop at 4 minutes, phrases are limited to 10 MB each and 40 a minute, and no audio is stored. If audio capture is unsupported, Auto falls back to live dictation in the browser's language. Requests ask Gemini for minimal thinking to keep each one fast (retried once without it if the model rejects that). If Google refuses the audio (for example a model without audio input), the server retries without the thinking option, then once with `TRANSCRIBE_FALLBACK_MODEL` (default `gemini-2.5-flash`), remembers what worked, and otherwise shows Google's reason on the page. `TRANSCRIBE_MODEL` sets the model; a smaller one such as a flash-lite model is quicker.

### Using Groq

On Groq (`LLM_PROVIDER=groq`) the chat model is `GROQ_MODEL` (default `llama-3.3-70b-versatile`) and Auto Detect transcription uses Groq Whisper (`GROQ_TRANSCRIBE_MODEL`, default `whisper-large-v3`, fallback `GROQ_TRANSCRIBE_FALLBACK`), which detects the spoken language itself. Whisper is weaker than Gemini on Telugu, especially when a sentence mixes Telugu and English. If `GOOGLE_GENERATIVE_AI_API_KEY` is also set, Auto Detect transcription uses Gemini instead (set `TRANSCRIBE_PROVIDER=groq` to force Whisper); the startup line `Auto mic transcription: ...` shows which is active. Whisper sometimes mistakes Telugu or Hindi for an unrelated language, so when it reports anything other than English, Hindi or Telugu (or writes the wrong script) the server re-reads the phrase as each of the three and keeps the one it is most confident about. Groq has no embeddings or Telugu voice, so without a Gemini key the memory search uses keywords and recency only and Telugu is read by the device voice. The server prints `Groq key check: ...` at startup.

### Natural Telugu voice (Gemini key needed)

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

`npm run eval` runs 332 offline cases: dates, the four comparison states, change timing, citation checks (including earlier mismatches as regressions), search budget, deadline, concurrency and cache behaviour, provider failure, conflicting sources, missing memory, whole-day recall, malicious pages, and restart persistence. No API keys needed.

`npm run bench` compares the search layer before and after the latest changes with a simulated provider and writes `evals/LAST_BENCH.md`.

`npm run eval:live` needs the server running (`npm run dev` in another terminal) and a separate demo profile: run `npm run seed -- eval` first, so the test chats never touch your own history. It asks the real model 11 questions and writes `evals/LAST_RUN.md` with time to first word, answer time, model calls, search and cache counts, tokens, estimated cost and citation checks.

Limits (search budget, concurrency, deadlines, cache lifetimes) and cost rates are set in `.env`; see `.env.example`.

See `DESIGN.md` for how it works and why.
