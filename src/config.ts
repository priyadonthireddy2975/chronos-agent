import "dotenv/config";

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
  hasGeminiKey: Boolean(process.env.GOOGLE_GENERATIVE_AI_API_KEY),
};
