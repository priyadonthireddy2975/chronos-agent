import "dotenv/config";
import { config } from "../src/config.js";
import { checkGeminiKey, checkGroqKey, checkTavilyKey } from "../src/keycheck.js";
import { validateSpeechModel } from "../src/speech.js";
import { sarvamSynthesize } from "../src/sarvam.js";
import { tavilySearch } from "../src/tools/search.js";

type Row = { name: string; status: "PASS" | "FAIL" | "SKIP"; detail: string };
const rows: Row[] = [];
const add = (name: string, status: Row["status"], detail: string) => rows.push({ name, status, detail });

const deepSearch = process.argv.includes("--search");

if (process.env.GOOGLE_GENERATIVE_AI_API_KEY) {
  const gemini = await checkGeminiKey(process.env.GOOGLE_GENERATIVE_AI_API_KEY);
  add("Gemini key", gemini.ok ? "PASS" : "FAIL", gemini.message);
} else {
  add("Gemini key", config.provider === "gemini" ? "FAIL" : "SKIP", config.provider === "gemini" ? "GOOGLE_GENERATIVE_AI_API_KEY is not set (needed for chat, voice and memory search)." : "Not set. Optional while using Groq.");
}

if (process.env.GROQ_API_KEY) {
  const groq = await checkGroqKey(process.env.GROQ_API_KEY, [config.groqModel, config.groqTranscribeModel]);
  add("Groq key", groq.ok ? "PASS" : "FAIL", groq.message);
} else {
  add("Groq key", config.provider === "groq" ? "FAIL" : "SKIP", config.provider === "groq" ? "GROQ_API_KEY is not set." : "Not set. Optional.");
}

const tavily = await checkTavilyKey(process.env.TAVILY_API_KEY);
add("Tavily key", tavily.ok ? "PASS" : "FAIL", tavily.message);

if (deepSearch && tavily.ok) {
  try {
    const started = Date.now();
    const outcome = await tavilySearch({ query: "Node.js release schedule" }, 15_000);
    add("Tavily search", outcome.hits.length ? "PASS" : "FAIL", `${outcome.hits.length} results in ${Date.now() - started} ms (uses 1 credit).`);
  } catch (error) {
    add("Tavily search", "FAIL", error instanceof Error ? error.message : String(error));
  }
} else {
  add("Tavily search", "SKIP", "Run with --search to make one real search (uses 1 credit).");
}

if (config.sarvam.key) {
  const started = Date.now();
  try {
    const audio = await sarvamSynthesize("Hello", { apiKey: config.sarvam.key, model: config.sarvam.model, speaker: config.sarvam.speaker });
    add("Sarvam voice", "PASS", `${config.sarvam.model} / ${config.sarvam.speaker} returned ${audio.length} bytes in ${Date.now() - started} ms (uses a few credits).`);
  } catch (error) {
    add("Sarvam voice", "FAIL", error instanceof Error ? error.message : "failed");
  }
} else {
  add("Sarvam voice", "SKIP", "SARVAM_API_KEY not set. Optional; Telugu uses the Gemini voice, English and Hindi the device voice.");
}

const speech = validateSpeechModel(config.speech.model);
add("Speech model", speech.ok ? "PASS" : "FAIL", speech.message);
add("Provider", "PASS", `Chat uses ${config.provider === "groq" ? `Groq (${config.groqModel})` : `Gemini (${config.model})`}.`);
add("Memory search", process.env.GOOGLE_GENERATIVE_AI_API_KEY ? "PASS" : "SKIP", process.env.GOOGLE_GENERATIVE_AI_API_KEY ? "Embeddings available." : "No Gemini key, so memory search uses keywords and recency only.");
add("Server address", "PASS", `${config.host}:${config.port}${config.host === "127.0.0.1" ? " (this computer only)" : " (reachable from other devices)"}`);

const width = Math.max(...rows.map((row) => row.name.length));
for (const row of rows) console.log(`${row.status.padEnd(4)}  ${row.name.padEnd(width)}  ${row.detail}`);
const failed = rows.filter((row) => row.status === "FAIL").length;
console.log(failed ? `\n${failed} check${failed === 1 ? "" : "s"} failed.` : "\nAll checks passed.");
process.exit(failed ? 1 : 0);
