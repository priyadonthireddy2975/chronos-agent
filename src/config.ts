import "dotenv/config";

type Env = Record<string, string | undefined>;

function num(env: Env, name: string, fallback: number) {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : fallback;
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
    maxSteps: Math.max(1, num(env, "AGENT_MAX_STEPS", 5)),
  };
}

export const config = {
  port: Number(process.env.PORT ?? 3000),
  model: process.env.GEMINI_MODEL ?? "gemini-3.8-flash",
  temperature: process.env.GEMINI_TEMPERATURE ? Number(process.env.GEMINI_TEMPERATURE) : 0.3,
  thinkingLevel: (process.env.GEMINI_THINKING ?? "low") as "minimal" | "low" | "medium" | "high",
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
  hasGeminiKey: Boolean(process.env.GOOGLE_GENERATIVE_AI_API_KEY),
  search: readSearchConfig(),
  cost: {
    inputUsdPerMTok: num(process.env, "COST_INPUT_USD_PER_MTOK", 0.3),
    outputUsdPerMTok: num(process.env, "COST_OUTPUT_USD_PER_MTOK", 2.5),
    searchUsd: num(process.env, "COST_SEARCH_USD", 0.008),
    extractUsd: num(process.env, "COST_EXTRACT_USD", 0.0016),
  },
};

export type SearchConfig = ReturnType<typeof readSearchConfig>;
