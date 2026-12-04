import "dotenv/config";

type Env = Record<string, string | undefined>;

function num(env: Env, name: string, fallback: number) {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
}

export function readHost(env: Env = process.env) {
  const value = (env.HOST ?? "").trim();
  return value || "127.0.0.1";
}

export function readSearchConfig(env: Env = process.env) {
  return {
    maxPerTurn: num(env, "SEARCH_MAX_PER_TURN", 8),
    maxExtractsPerTurn: num(env, "EXTRACT_MAX_PER_TURN", 2),
    concurrency: Math.max(1, num(env, "SEARCH_CONCURRENCY", 4)),
    deadlineMs: num(env, "SEARCH_DEADLINE_MS", 25_000),
    requestTimeoutMs: num(env, "SEARCH_TIMEOUT_MS", 15_000),
    extractTimeoutMs: num(env, "EXTRACT_TIMEOUT_MS", 7_000),
    ttlVolatileMs: num(env, "CACHE_TTL_VOLATILE_SEC", 300) * 1000,
    ttlStableMs: num(env, "CACHE_TTL_STABLE_SEC", 1800) * 1000,
    volatileWindowDays: num(env, "CACHE_VOLATILE_WINDOW_DAYS", 14),
    cacheMaxEntries: num(env, "CACHE_MAX_ENTRIES", 200),
    prefetchEnabled: (env.PREFETCH_ENABLED ?? "1").trim() !== "0",
    prefetchMax: num(env, "PREFETCH_MAX_QUERIES", 5),
    prefetchDeadlineMs: num(env, "PREFETCH_DEADLINE_MS", 2500),
    maxSteps: Math.max(1, num(env, "AGENT_MAX_STEPS", 5)),
  };
}

const groqKey = Boolean(process.env.GROQ_API_KEY?.trim());
const geminiKey = Boolean(process.env.GOOGLE_GENERATIVE_AI_API_KEY?.trim());
const wanted = (process.env.LLM_PROVIDER ?? "").trim().toLowerCase();
const provider: "groq" | "gemini" = wanted === "gemini" ? "gemini" : wanted === "groq" ? "groq" : groqKey ? "groq" : "gemini";

export const config = {
  host: readHost(),
  provider,
  groqModel: process.env.GROQ_MODEL ?? "llama-3.3-70b-versatile",
  groqTranscribeModel: process.env.GROQ_TRANSCRIBE_MODEL ?? "whisper-large-v3",
  groqTranscribeFallback: process.env.GROQ_TRANSCRIBE_FALLBACK ?? "whisper-large-v3-turbo",
  hasLlmKey: provider === "groq" ? groqKey : geminiKey,
  hasGroqKey: groqKey,
  port: Number(process.env.PORT ?? 3000),
  model: process.env.GEMINI_MODEL ?? "gemini-3.8-flash",
  temperature: process.env.GEMINI_TEMPERATURE ? Number(process.env.GEMINI_TEMPERATURE) : 0.3,
  thinking: (["minimal", "low", "medium", "high"].includes(process.env.GEMINI_THINKING ?? "") ? process.env.GEMINI_THINKING : "auto") as "auto" | "minimal" | "low" | "medium" | "high",
  embeddingModel: process.env.EMBEDDING_MODEL ?? "gemini-embedding-001",
  embeddingDims: 768,
  minSimilarity: Number(process.env.MEMORY_MIN_SIMILARITY ?? 0.6),
  memoryTokenBudget: Number(process.env.MEMORY_TOKEN_BUDGET ?? 1500),
  defaultProfile: process.env.DEFAULT_PROFILE ?? "default",
  speech: {
    enabled: (process.env.TTS_ENABLED ?? "1").trim() !== "0",
    model: process.env.TTS_MODEL ?? "gemini-3.8-flash-tts",
    voice: process.env.TTS_VOICE ?? "Kore",
  },
  sarvam: {
    key: (process.env.SARVAM_API_KEY ?? "").trim(),
    model: process.env.SARVAM_TTS_MODEL ?? "bulbul:v3",
    speaker: process.env.SARVAM_SPEAKER ?? "shubh",
  },
  ocrModel: process.env.OCR_MODEL ?? process.env.GEMINI_MODEL ?? "gemini-3.5-flash-lite",
  chatPerMinute: num(process.env, "CHAT_PER_MINUTE", 30),
  attachmentContextChars: num(process.env, "ATTACHMENT_CONTEXT_CHARS", 24000),
  backgroundIdleMs: Number(process.env.BACKGROUND_IDLE_MS ?? 15000),
  hasGeminiKey: geminiKey,
  search: readSearchConfig(),
  cost: {
    inputUsdPerMTok: num(process.env, "COST_INPUT_USD_PER_MTOK", 0.3),
    outputUsdPerMTok: num(process.env, "COST_OUTPUT_USD_PER_MTOK", 2.5),
    searchUsd: num(process.env, "COST_SEARCH_USD", 0.008),
    extractUsd: num(process.env, "COST_EXTRACT_USD", 0.0016),
  },
};

export type SearchConfig = ReturnType<typeof readSearchConfig>;
