import "dotenv/config";

export const config = {
  port: Number(process.env.PORT ?? 3000),
  model: process.env.GEMINI_MODEL ?? "gemini-3.8-flash",
  hasGeminiKey: Boolean(process.env.GOOGLE_GENERATIVE_AI_API_KEY),
};
