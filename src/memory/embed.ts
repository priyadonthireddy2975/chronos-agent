import { google } from "../gemini.js";
import { embed } from "ai";
import { config } from "../config.js";

function normalize(values: number[]) {
  let sum = 0;
  for (const v of values) sum += v * v;
  const norm = Math.sqrt(sum) || 1;
  return Float32Array.from(values, (v) => v / norm);
}

export async function embedText(text: string, kind: "query" | "document", timeoutMs = 8000, retries = 1) {
  const { embedding } = await embed({
    model: google.embeddingModel(config.embeddingModel),
    value: text.slice(0, 2000),
    maxRetries: retries,
    abortSignal: AbortSignal.timeout(timeoutMs),
    providerOptions: {
      google: {
        outputDimensionality: config.embeddingDims,
        taskType: kind === "query" ? "RETRIEVAL_QUERY" : "RETRIEVAL_DOCUMENT",
      },
    },
  });
  return normalize(embedding);
}

export function dot(a: Float32Array, b: Float32Array) {
  const n = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += a[i] * b[i];
  return sum;
}
