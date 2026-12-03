type ProviderOptions = Record<string, Record<string, any>>;
import { createGroq } from "@ai-sdk/groq";
import { config } from "./config.js";
import { google, timedFetchFor } from "./gemini.js";

export const groq = createGroq({ fetch: timedFetchFor("groq") as typeof fetch });

export function chatModel() {
  return config.provider === "groq" ? groq(config.groqModel) : google(config.model);
}

export function thinkingOptions(level: "minimal" | "low" | "medium" | "high"): ProviderOptions {
  return config.provider === "gemini" ? { google: { thinkingConfig: { thinkingLevel: level } } } : {};
}

export function structuredOptions(level: "minimal" | "low" | "medium" | "high"): ProviderOptions {
  return config.provider === "groq" ? { groq: { structuredOutputs: false } } : thinkingOptions(level);
}
