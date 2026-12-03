import { generateText, streamText } from "ai";
import { google } from "@ai-sdk/google";
import { config } from "../src/config.js";
import { embedText } from "../src/memory/embed.js";
import { createTranscriber } from "../src/transcribe.js";
import { wavFromPcm } from "../src/speech.js";

const runs = Number(process.env.LATENCY_RUNS ?? 3);
const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

async function time(label: string, task: () => Promise<unknown>) {
  const ms: number[] = [];
  let failure = "";
  for (let i = 0; i < runs; i++) {
    const start = performance.now();
    try {
      await task();
      ms.push(Math.round(performance.now() - start));
    } catch (error) {
      failure = error instanceof Error ? error.message.slice(0, 120) : String(error);
    }
  }
  console.log(`${label.padEnd(46)} ${ms.length ? `median ${median(ms)} ms  (${ms.join(", ")})` : `failed: ${failure}`}${failure && ms.length ? `  [some failed: ${failure}]` : ""}`);
}

async function firstToken(level: "minimal" | "low") {
  const start = performance.now();
  const result = streamText({ model: google(config.model), prompt: "Reply with one short sentence about the sea.", providerOptions: { google: { thinkingConfig: { thinkingLevel: level } } }, maxRetries: 0 });
  for await (const part of result.fullStream) {
    if (part.type === "text-delta") return performance.now() - start;
    if (part.type === "error") throw part.error instanceof Error ? part.error : new Error(String(part.error));
  }
  return performance.now() - start;
}

const samples = 16000 * 3;
const tone = Buffer.alloc(samples * 2);
for (let i = 0; i < samples; i++) tone.writeInt16LE(Math.round(Math.sin((i / 16000) * 2 * Math.PI * 220) * 6000), i * 2);
const wav = wavFromPcm(tone, 16000);

console.log(`Model ${config.model}, transcription model ${process.env.TRANSCRIBE_MODEL ?? config.model}, ${runs} runs each\n`);
await time("embedding one query (memory lookup)", () => embedText("What did I ask about Postgres?", "query", 8000, 0));
await time("transcribing 3 s of audio (one phrase)", () => createTranscriber({ apiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY, model: process.env.TRANSCRIBE_MODEL ?? config.model, perMinute: 1000 }).transcribe(wav));
await time("first word, thinking minimal", () => firstToken("minimal"));
await time("first word, thinking low", () => firstToken("low"));
await time("whole short reply (no search)", () => generateText({ model: google(config.model), prompt: "Say hello.", maxRetries: 0 }));
console.log("\nA chat turn adds: memory lookup, then the first word (plus a search of about 1 to 4 s when the model searches).");
console.log("On the free tier, requests over the per-minute limit are delayed or retried; that shows up here as a failure or a large number.");
process.exit(0);
