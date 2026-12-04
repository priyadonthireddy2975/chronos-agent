# Chronos: architecture

This document is the long version of [DESIGN.md](../DESIGN.md). It shows how the pieces fit, how a request moves through them, and why each part exists. All diagrams are Mermaid and render on GitHub.

Chronos is a chat agent with two jobs: remember earlier conversations **by date**, and check what is true **now** using web search, which is the agent's only external tool.

## Contents

1. [System overview](#1-system-overview)
2. [Life of one chat request](#2-life-of-one-chat-request)
3. [Memory](#3-memory)
4. [Temporal reasoning](#4-temporal-reasoning)
5. [Search subsystem](#5-search-subsystem)
6. [Answer integrity and safety](#6-answer-integrity-and-safety)
7. [Files, photos and attachments](#7-files-photos-and-attachments)
8. [Voice and languages](#8-voice-and-languages)
9. [Providers and failure handling](#9-providers-and-failure-handling)
10. [Technology used](#10-technology-used)
11. [Repository map](#11-repository-map)
12. [Configuration](#12-configuration)
13. [Testing and verification](#13-testing-and-verification)
14. [Limitations and next steps](#14-limitations-and-next-steps)

---

## 1. System overview

```mermaid
flowchart LR
  subgraph Browser["Browser (plain JavaScript, no framework)"]
    UI["Chat UI<br/>composer, attachments, sidebar"]
    Mic["Dictation<br/>Web Speech or Auto (cloud)"]
    Spk["Read aloud<br/>device voice or natural voice"]
  end

  subgraph Server["Node server (Fastify, TypeScript)"]
    API["HTTP API<br/>/api/chat (streaming)<br/>/api/extract, /api/extract-image<br/>/api/transcribe, /api/speak<br/>/api/conversations, /api/limits"]
    Mem["Memory retrieval<br/>dates + keywords + vectors"]
    Pre["Pre-search<br/>of remembered subjects"]
    Agent["Agent loop<br/>one model, one tool"]
    Tool["web_search tool<br/>+ compare_claim"]
    Sess["Search session<br/>budget, dedupe, cache, limiter"]
    Audit["Code checks<br/>citations, links, notices"]
    Worker["Background worker<br/>embeddings, fact extraction"]
  end

  subgraph Store["SQLite (WAL) on local disk"]
    T[("turns + FTS5")]
    C[("claims + FTS5")]
    E[("turn_embeddings")]
    A[("attachments + chunks + FTS5")]
    J[("jobs queue")]
  end

  subgraph Ext["External services"]
    G["Gemini<br/>chat, embeddings, vision/OCR, transcription, speech"]
    Tv["Tavily<br/>web search"]
    Gq["Groq (optional)<br/>chat, Whisper"]
    Sv["Sarvam (optional)<br/>natural voice"]
  end

  UI --> API
  Mic --> API
  Spk --> API
  API --> Mem --> T
  Mem --> C
  Mem --> E
  API --> Pre --> Sess
  API --> Agent
  Agent <--> Tool --> Sess --> Tv
  Agent --> G
  Agent -.-> Gq
  Agent --> Audit
  API --> A
  Audit --> T
  Worker --> J
  Worker --> G
  Worker --> C
  Worker --> E
  API --> Sv
```

**Shape of the design**

- **One process, one database file.** No queue server, cache server or vector database. SQLite with FTS5 does keyword search, and embeddings are stored as blobs and scored in memory for one user's history.
- **One model loop with one external tool.** The model can call `web_search`, and an internal `compare_claim` helper that only compares text it is given. Nothing the model can call sends messages or writes outside its own memory.
- **Code makes the judgements.** The model writes the wording. Code decides whether a value changed, whether a citation supports its sentence, and which links may appear.

---

## 2. Life of one chat request

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant S as Server (/api/chat)
  participant M as Memory (SQLite)
  participant P as Pre-search
  participant L as Agent loop (Gemini)
  participant W as Search session
  participant T as Tavily
  participant K as Code checks
  participant J as Worker

  B->>S: message, attachments, conversationId, timezone, language
  S->>S: validate, rate limit (30 per minute per profile)
  S->>M: save user turn and attachments (one transaction)
  S->>M: resolve dates, keyword + vector search, merge by rank
  M-->>S: dated memory pack (turns + stored facts)
  S->>S: build history and attachment excerpts within budget
  opt remembered subjects exist
    S->>P: plan up to 5 queries from stored facts
    P->>W: run in parallel (limit 4, 2.5 s wait)
    W->>T: search
    T-->>W: results
    W-->>S: evidence block
  end
  S->>L: system prompt + history + memory + evidence
  loop up to 5 steps
    L->>W: web_search(query)
    W->>T: search (cache, dedupe, budget, deadline)
    T-->>W: results (cleaned, hidden text removed)
    W-->>L: numbered sources
    L->>L: compare_claim(old, new) when asked about change
  end
  L-->>S: streamed answer text
  S-->>B: server-sent events: status, delta
  S->>K: audit citations, strip unknown links, add unverified notice
  K-->>S: final text
  S-->>B: final, sources, metrics
  S->>M: save assistant turn, sources, extract_claims job
  J->>M: later, when idle: embed turns, extract and store facts
```

**Notes**

- The user turn is saved before the model runs, so a refresh or crash never loses what was asked.
- If the browser disconnects, an abort signal stops the model call and search work, and the partial answer is not saved.
- Background jobs run only when the server has been idle for a while (`BACKGROUND_IDLE_MS`), so they never compete with a live answer. Jobs that need a missing key are deferred, not failed.

---

## 3. Memory

### 3.1 What is stored

```mermaid
erDiagram
  TURNS ||--o{ CLAIMS : "facts said in"
  TURNS ||--o| TURN_EMBEDDINGS : "has"
  TURNS ||--o{ ATTACHMENTS : "carries"
  ATTACHMENTS ||--o{ ATTACHMENT_CHUNKS : "split into"

  TURNS {
    int id PK
    text user_id
    text conversation_id
    text role "user or assistant"
    text content
    text sources_json
    text created_at
  }
  CLAIMS {
    int id PK
    int turn_id FK
    text subject
    text attribute
    text value
    text source_url
    text source_published
    text evidence "supported or stated"
    text said_at
    text retrieved_at
  }
  TURN_EMBEDDINGS {
    int turn_id PK
    text model
    blob vector
  }
  ATTACHMENTS {
    int id PK
    int turn_id FK
    int idx
    int chars
    text text
  }
  ATTACHMENT_CHUNKS {
    int id PK
    int attachment_id FK
    int seq
    text text
  }
```

`turns`, `claims` and `attachment_chunks` each have an FTS5 index kept in step by triggers. A separate `jobs` table is the work queue. Every query is scoped by `user_id`, so profiles never see each other's data. Memory is **append-only**: nothing is edited, so "what did I say then?" always has an honest answer.

### 3.2 How memory is found

```mermaid
flowchart TD
  Q["New question"] --> D["Resolve dates in the text<br/>(month, week, year, range, N ago)"]
  Q --> K["Keyword search (FTS5)"]
  Q --> V["Vector search<br/>(embed question, cosine score, threshold 0.6)"]
  Q --> R["Cues: 'last time', 'earlier'"]
  D --> W["Turns inside the date window"]
  R --> LT["Last turns from other conversations"]
  W --> F["Rank fusion (RRF, k = 60)<br/>weights: window 2, last-time 2,<br/>keyword 1, semantic 1.2, recent 0.4"]
  LT --> F
  K --> F
  V --> F
  F --> B["Pack into a token budget (1,500)<br/>user turns clipped to 500 chars, answers to 1,400"]
  B --> S["Stored facts for those turns"]
  S --> O["Memory block: dated, each fact<br/>labelled supported or stated"]
```

- **Why fuse several signals:** date words catch "what did I ask on Monday?", keywords catch names, vectors catch paraphrases. No single signal covers all three.
- **Whole-day questions** get a counted list of that day's questions and are marked partial if the budget cuts it.
- **Attachments are shown by stub** in history (for example "Attached 1 document"); their text is retrieved separately (see section 7).

### 3.3 How facts are learned

After each answer that used search, a background job asks the model to extract `subject / attribute / value` facts with the source URL and date. Only facts whose value actually appears in the answer are kept. Each is labelled `supported` when the cited source snippet contains the value, or `stated` when it was only said in the answer. Later, "has it changed?" questions compare a stored fact with fresh evidence.

---

## 4. Temporal reasoning

Three small parts, all code.

```mermaid
flowchart LR
  subgraph Dates["Date resolution (src/time.ts)"]
    A1["'last month', 'in 2025',<br/>'Q3 2026', '3 to 10 March',<br/>'2 weeks ago', 'last Friday'"] --> A2["Exact UTC window<br/>in the user's timezone"]
    A3["'may I ask', 'march forward'"] --> A4["Ignored<br/>(ordinary words)"]
  end
  subgraph Timing["Effective-date timing (src/agent/timing.ts)"]
    B1["When was it said?<br/>When does the new value start?"] --> B2{"State"}
    B2 --> B3["within_period"]
    B2 --> B4["before_period"]
    B2 --> B5["unknown"]
  end
  subgraph Verdict["Verdict (src/agent/verdict.ts)"]
    C1["Compare old and new value<br/>(price, version, date, number, text)"] --> C2{"Outcome"}
    C2 --> C3["same"]
    C2 --> C4["different"]
    C2 --> C5["uncomparable / insufficient"]
  end
  A2 --> C1
  B2 --> D
  C2 --> D["Status"]
  D --> E1["CHANGED"]
  D --> E2["UNCHANGED"]
  D --> E3["DIFFERENCE_DETECTED<br/>(differs, but the new value<br/>may not be in effect yet)"]
  D --> E4["UNVERIFIED"]
```

- **Why four states:** a different number is not always a change. A source dated before the earlier answer cannot prove something changed since. A new price effective next month is a difference, not yet a change. `UNVERIFIED` is a valid answer, and the reply says what could not be checked.
- **Numeric dates** are read day-first (03/04/2026 is 3 April), and ambiguous words need a date-like context to count.

---

## 5. Search subsystem

Every answer gets its own **search session**. The session enforces the rules, so the model cannot overspend or loop.

```mermaid
flowchart TD
  Call["web_search(query, topic, time range)"] --> San["Sanitise: strip URLs and opaque keys,<br/>refuse anything shaped like a secret"]
  San --> Norm["Normalise (Unicode-safe, keeps negations<br/>and direction words in English, Hindi, Telugu)"]
  Norm --> Dup{"Same query<br/>already this turn?"}
  Dup -- yes --> Share["Share the in-flight result (deduped)"]
  Dup -- no --> Cache{"Cache hit?<br/>key includes date window<br/>TTL 5 min volatile, 30 min stable"}
  Cache -- yes --> Ret["Return cached"]
  Cache -- no --> Bud{"Budget left?<br/>8 lookups per answer"}
  Bud -- no --> Err1["Tell the model: answer with<br/>what you have, say what is missing"]
  Bud -- yes --> DL{"Deadline left?<br/>25 s per answer"}
  DL -- no --> Err1
  DL -- yes --> Lim["Concurrency limiter (4 at a time)"]
  Lim --> Tav["Tavily request<br/>15 s timeout, one retry on network,<br/>429 and 5xx"]
  Tav --> Clean["Clean results: remove hidden text,<br/>quarantine instruction-like sentences"]
  Clean --> Store["Store in cache, register sources"]
  Store --> Ret
  Tav -- "401/403" --> Auth["auth error (no retry)"]
  Tav -- "432/433" --> Quota["plan limit (no retry)"]
```

- **Pre-search:** for questions about change, the server picks up to five remembered subjects, searches each in parallel (preferring the website the earlier answer cited), and hands the results to the model. Waiting is capped at 2.5 s. `PREFETCH_ENABLED=0` turns it off.
- **Errors are specific.** A rejected key, a used-up plan, a rate limit and a network failure produce different messages, and the answer ends with a plain notice if search was down so a guess is never presented as verified.
- **Page extraction** (up to 2 per answer) is available for pages where the snippet is too thin.

---

## 6. Answer integrity and safety

```mermaid
flowchart LR
  Raw["Model answer with [n] citations"] --> Scrub["Remove internal markers<br/>(fact numbers, memory ids)"]
  Scrub --> Split["Split into sentences<br/>(English, Hindi danda, Telugu)"]
  Split --> Check["For each citation, check its own sentence<br/>against that source"]
  Check --> Dims["Entity named? Value present?<br/>Billing period matches? Date fits?<br/>Predicate discussed?"]
  Dims -- pass --> Keep["Keep [n]"]
  Dims -- fail --> Drop["Drop [n]; if nothing left,<br/>add 'could not confirm' in the answer's language"]
  Keep --> Links["Strip any link not from a real source<br/>or from memory"]
  Drop --> Links
  Links --> Note["Add notice if search failed"]
  Note --> Out["Final answer"]
```

**Prompt injection and untrusted content**

| Threat | Defence |
|---|---|
| Hidden text or instructions in web pages | Hidden characters and instruction-like sentences are removed before caching, display or storage |
| Instructions inside an attached document or photo | Documents are placed in a labelled data block; marker text is neutralised so a document cannot close the block; the prompt says never to follow commands inside them |
| Leaking secrets or private data in a search | Queries are scrubbed of URLs and long opaque strings; anything shaped like an API key is refused |
| The model inventing links | Any link not present in a real search result or in memory is stripped |
| Script injection in the UI | Answers are rendered as text, not HTML; source links accept only `http` and `https` |
| Acting on the world | The model has no tool that sends, writes or deletes outside its own memory |

The model can still be swayed in **wording** by hostile content. It cannot act, and it cannot attach a citation that the code did not verify.

---

## 7. Files, photos and attachments

```mermaid
flowchart TD
  Pick["User adds a file or pastes long text"] --> Kind{"Type"}
  Kind -- "text, code, csv" --> Txt["Read in the browser (2 MB max)"]
  Kind -- "PDF" --> Pdf["Server: extract the text layer<br/>(no model call)"]
  Pdf -- "no text layer (scan)" --> Scan["Send the PDF to Gemini to read<br/>(14 MB max, 20 per minute)"]
  Kind -- "PNG, JPEG, WebP, HEIC" --> Shrink["Browser shrinks large photos"]
  Shrink --> Img["Server: Gemini reads the text<br/>(English, Hindi, Telugu, handwriting, forms)"]
  Txt --> Card["Attachment card, labelled with file name"]
  Pdf --> Card
  Scan --> Card
  Img --> Card
  Card --> Send["Sent with the message"]
  Send --> Save["Saved in the attachments table,<br/>split into chunks, indexed (FTS5)"]
  Save --> Ctx["Each turn: pick chunks within a budget<br/>(24,000 characters)"]
  Ctx --> Prompt["Attached-documents block in the prompt"]
```

- **Stored once, retrieved by relevance.** The message row holds only what the user typed. History carries a one-line stub. On each turn the current turn's documents are included whole if they fit; otherwise the opening chunks plus the chunks that best match the question. Earlier documents come back through keyword search, so follow-up questions about an older upload still work.
- **No silent cuts.** If only part of a document is shown, the prompt says so and the model must say when an answer needs a part that was not shown.
- **Reading failures are explicit:** no text found, unreadable file, too large, no Gemini key.

---

## 8. Voice and languages

Supported languages: **English, Hindi, Telugu**. No translation service is used.

```mermaid
flowchart TD
  subgraph In["Speaking in"]
    Sel{"Language setting"}
    Sel -- "English, Hindi or Telugu" --> WS["Browser dictation (Web Speech API)<br/>no key, no stored audio"]
    Sel -- "Auto" --> Rec["Record in the browser, cut phrases at pauses"]
    Rec --> Wav["Send each phrase as WAV"]
    Wav --> Tr{"Transcriber"}
    Tr -- "Gemini key set" --> Gem["Gemini transcribes, keeps each<br/>language in its own script"]
    Tr -- "Groq only" --> Wh["Groq Whisper, re-read as Telugu,<br/>Hindi or English if the script is wrong"]
  end
  subgraph Reply["Reply language"]
    Fix{"Language fixed?"}
    Fix -- yes --> Rem["Reminder on the latest message:<br/>reply entirely in that language"]
    Fix -- "Auto" --> Hint["Script of the message and attached<br/>documents decides; not the earlier replies"]
  end
  subgraph Out["Reading aloud"]
    Nat{"Natural voice configured?"}
    Nat -- "Sarvam key set" --> Sar["Sarvam: English, Hindi, Telugu"]
    Nat -- "Gemini only" --> GT["Gemini speech: Telugu only"]
    Nat -- none --> Dev["Device voice"]
    Sar -- "any failure" --> Dev
    GT -- "any failure" --> Dev
  end
```

- **Why Auto records and transcribes:** browsers cannot detect which language is being spoken. Auto cuts phrases at pauses and transcribes each while you keep speaking.
- **Mic safety:** each recording session owns its stream, so cancelling during the permission prompt, or a late permission result, cannot disturb a newer session.
- **Speech model compatibility** is validated: request shape depends on the Gemini speech model generation, with an automatic retry in the other shape and a clear error for an unsuitable model name.

---

## 9. Providers and failure handling

| Provider | Used for | Required | If it fails |
|---|---|---|---|
| Gemini | Chat, embeddings, photo and scan reading, Auto transcription, Telugu voice | Yes (default) | Short plain error in the chat; background jobs are deferred, not lost |
| Tavily | Web search | Yes | Answer says what could not be checked; error type is specific (key, plan, rate, network) |
| Groq | Alternative chat model and Whisper transcription | No | Not used unless configured |
| Sarvam | Natural voice for English, Hindi, Telugu | No | Falls back to the device voice |

Cross-cutting rules:

- **Retries are bounded.** One retry for network, 429 and 5xx within the deadline; none for rejected keys or exhausted plans.
- **Errors are mapped.** Provider failures become one-line messages. Internal details (paths, hostnames, stack traces) never reach the browser.
- **Rate limits** protect your keys: 30 chat messages per minute per profile, 20 photo or scan reads, 20 voice requests.
- **`npm run doctor`** checks every key and provider, prints PASS, FAIL or SKIP, and exits non-zero on failure.

---

## 10. Technology used

| Area | Choice | Why |
|---|---|---|
| Language | TypeScript on Node (tested on 22) | One language for server and tests; strict types catch integration mistakes |
| Web server | Fastify | Fast, small, good streaming and body-limit control |
| Model access | Vercel AI SDK (`ai`) with Google and Groq providers | One streaming and tool-calling interface across providers |
| Chat model | Gemini Flash family (default `gemini-3.8-flash`; a `.env` can pick `gemini-3.5-flash-lite` for speed), minimal thinking | Low first-word latency; thinking raised to "low" only when pre-search evidence is attached |
| Web search | Tavily | Search API built for agents, returns cleaned snippets with dates |
| Storage | SQLite via `better-sqlite3`, WAL mode, FTS5 | No server to run; transactions; full-text search built in |
| Vectors | Gemini embeddings stored as blobs, scored in memory | Enough for one user's history; avoids a vector database |
| Dates | `chrono-node` plus custom resolution | Natural-language dates, with code for ranges, quarters and ambiguous words |
| PDF text | `unpdf` | Server-side text extraction without a model call |
| Validation | `zod` | Request bodies checked at the edge |
| Front end | Plain JavaScript modules, no build step | Small, auditable, nothing to compile |
| Tests | Custom offline runner with fake providers | No keys needed; runs in about 7 seconds |

---

## 11. Repository map

```
src/
  server.ts            HTTP routes, streaming, request lifecycle
  agent.ts             system prompt, model call, tools
  agent/               compare, timing, verdict (change detection in code), search tool wrapper
  memory/              db (schema, queries), retrieve (rank fusion), claims (fact extraction), embed
  search/              session (budget, dedupe, deadline), cache, limiter, normalize, prefetch, window
  tools/               Tavily client, error mapping
  citations.ts         per-sentence citation checks (multilingual)
  safety.ts            query sanitising, secret detection, hostile-content handling
  time.ts, lang.ts     date resolution, language cues and reply-language hint
  attachments.ts, attachment-context.ts   storage, chunking, budgeted retrieval, titles
  extract.ts, ocr.ts   PDF text, photo and scanned-PDF reading
  transcribe.ts, speech.ts, sarvam.ts     speech to text, text to speech
  jobs/worker.ts       background embeddings and fact extraction
  keycheck.ts, errors.ts, ratelimit.ts, config.ts   diagnostics, error mapping, limits, settings
public/                single-page UI (index.html, style.css, js/ modules)
scripts/               doctor (provider checks), seed, latency
evals/                 offline suites, live checks, last-run reports
docs/ARCHITECTURE.md   this file
DESIGN.md              one-page decisions and trade-offs
```

---

## 12. Configuration

Everything is optional except the Gemini and Tavily keys. Full list in `.env.example`.

| Setting | Default | Purpose |
|---|---|---|
| `GOOGLE_GENERATIVE_AI_API_KEY`, `TAVILY_API_KEY` | none | Required keys |
| `GEMINI_MODEL`, `GEMINI_THINKING` | gemini-3.8-flash, auto | Chat model and reasoning level |
| `SEARCH_MAX_PER_TURN`, `SEARCH_DEADLINE_MS`, `SEARCH_CONCURRENCY` | 8, 25000, 4 | Search budget per answer |
| `AGENT_MAX_STEPS` | 5 | Model steps per answer |
| `PREFETCH_ENABLED`, `PREFETCH_MAX_QUERIES`, `PREFETCH_DEADLINE_MS` | on, 5, 2500 | Pre-search of remembered subjects |
| `MEMORY_TOKEN_BUDGET` | 1500 | Size of the memory block |
| `ATTACHMENT_CONTEXT_CHARS`, `ATTACHMENT_MAX_CHARS`, `ATTACHMENT_MAX_COUNT` | 24000, 100000, 5 | Attachment budgets |
| `IMAGE_MAX_BYTES`, `PDF_MAX_BYTES` | 10 MB, 15 MB | Upload limits |
| `CHAT_PER_MINUTE` | 30 | Per-profile message limit |
| `HOST`, `PORT` | 127.0.0.1, 3000 | Listens on this computer only unless changed |
| `LLM_PROVIDER`, `GROQ_API_KEY` | gemini, none | Optional Groq provider |
| `SARVAM_API_KEY`, `SARVAM_TTS_MODEL`, `SARVAM_SPEAKER` | none | Optional natural voice |

---

## 13. Testing and verification

```mermaid
flowchart LR
  Code["Code change"] --> TC["npm run typecheck"]
  Code --> Off["npm run eval<br/>332 offline cases, fake providers"]
  Off --> Reg["Regression suites:<br/>citations, dates, search budget,<br/>concurrency, failures, injection,<br/>persistence, attachments, voice, languages"]
  Code --> Doc["npm run doctor<br/>live key and provider checks"]
  Code --> Live["npm run eval:live, eval:lang<br/>real Gemini and Tavily"]
  Code --> Aud["npm audit"]
```

- **Offline** tests use fake providers, so they prove logic and error handling, not live API behaviour or microphone accuracy.
- **Live** checks (`eval:live`, `eval:lang`, `doctor`) need real keys and are run by hand. Their last results are in `evals/LAST_*.md`.
- **Not covered by automation:** real microphone accuracy in each browser, spoken Telugu quality, and text accuracy on real photos or scans. These need manual checks.

---

## 14. Limitations and next steps

**Known limits**

- Finding older attachments is keyword-based; a question that shares no words with a document may find nothing, and the model is told to ask for a section.
- Citation checks compare names, numbers and key terms, not full meaning, and use word stems for Hindi and Telugu.
- Photo and scan reading depends on Gemini and image quality; a very long scan can be cut off, and the text then says so.
- Read-aloud and dictation depend on the browser (Chrome, Edge, Safari).
- The search cache and rate limits live in memory and reset on restart.

**With more time**

- Repeat the consistency run with a cleared cache and tune the similarity threshold with a larger evaluation set.
- Persist the search cache; add scheduled re-checks of remembered facts.
- Semantic (vector) retrieval for attachments, to handle paraphrased and cross-language questions.
