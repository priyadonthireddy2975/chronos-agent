import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { ModelMessage } from "ai";
import { config } from "./config.js";
import { runAgent, publicSource, type Source } from "./agent.js";
import { addTurn, addTurnWithJobs, conversationTurns, listConversations, recentTurns } from "./memory/db.js";
import { buildMemoryPack } from "./memory/retrieve.js";
import { safeTimezone } from "./time.js";
import { startWorker } from "./jobs/worker.js";
import { auditCitations, citedIds, scrubInternal } from "./citations.js";
import { createSession } from "./search/session.js";
import { prefetchEvidence } from "./search/prefetch.js";
import { buildMetrics, unverifiedNotice } from "./metrics.js";
import { neutralizeMarkers, stripUnknownUrls } from "./safety.js";
import { languageSetting, selectedLanguage } from "./lang.js";
import { touch } from "./activity.js";
import { checkGeminiKey, checkGroqKey, pickGroqModels } from "./keycheck.js";
import { createGroqTranscriber, createTranscriber, TranscribeError, transcribeMaxBytes } from "./transcribe.js";
import { createSpeechService, SpeechError, speechMaxChars } from "./speech.js";
import { ExtractError, pdfMaxBytes, pdfToText } from "./extract.js";
import { attachmentLimits, checkAttachments, composeMessage, splitMessage } from "./attachments.js";

const idPattern = /^[A-Za-z0-9_-]{8,80}$/;
const profilePattern = /^[a-z0-9_-]{1,40}$/;

const body = z.object({
  message: z.string().max(4000),
  attachments: z.array(z.string().min(1)).max(attachmentLimits.maxCount).optional(),
  conversationId: z.string().regex(idPattern),
  timezone: z.string().optional(),
  language: z.string().regex(languageSetting).optional(),
});

function profileOf(header: unknown) {
  const value = typeof header === "string" ? header.trim().toLowerCase() : "";
  return profilePattern.test(value) ? value : config.defaultProfile;
}

const app = Fastify({ logger: false });
const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
await app.register(fastifyStatic, { root: publicDir });

app.addContentTypeParser("application/pdf", { parseAs: "buffer", bodyLimit: pdfMaxBytes }, (_request, payload, done) => done(null, payload));

app.post("/api/extract", { bodyLimit: pdfMaxBytes }, async (request, reply) => {
  if (!Buffer.isBuffer(request.body)) return reply.code(415).send({ error: "Send the file as application/pdf." });
  try {
    return await pdfToText(new Uint8Array(request.body));
  } catch (error) {
    if (error instanceof ExtractError) return reply.code(error.status).send({ error: error.message });
    throw error;
  }
});

const speech = createSpeechService({ apiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY, model: config.speech.model, voice: config.speech.voice });

app.addContentTypeParser("audio/wav", { parseAs: "buffer", bodyLimit: transcribeMaxBytes }, (_request, payload, done) => done(null, payload));

const groqTranscriber = createGroqTranscriber({ apiKey: process.env.GROQ_API_KEY, model: config.groqTranscribeModel, fallbackModel: config.groqTranscribeFallback, perMinute: 30 });
const useGeminiForSpeech = config.hasGeminiKey && (process.env.TRANSCRIBE_PROVIDER ?? "").trim().toLowerCase() !== "groq";
const transcriber = !useGeminiForSpeech && config.hasGroqKey
  ? { transcribe: (audio: Buffer) => groqTranscriber.transcribe(audio) }
  : createTranscriber({ apiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY, model: process.env.TRANSCRIBE_MODEL ?? config.model, fallbackModel: process.env.TRANSCRIBE_FALLBACK_MODEL ?? "gemini-2.5-flash", perMinute: 40 });

app.post("/api/transcribe", { bodyLimit: transcribeMaxBytes }, async (request, reply) => {
  if (!Buffer.isBuffer(request.body)) return reply.code(415).send({ error: "Send the recording as audio/wav." });
  touch();
  const startedAt = Date.now();
  try {
    const text = await transcriber.transcribe(request.body);
    console.log(`transcribe: ${Date.now() - startedAt}ms for ${((request.body.length - 44) / 32000).toFixed(1)}s of audio`);
    touch();
    return { text };
  } catch (error) {
    if (error instanceof TranscribeError) return reply.code(error.status).send({ error: error.message });
    throw error;
  }
});

app.post("/api/speak", async (request, reply) => {
  if (!config.speech.enabled) return reply.code(503).send({ error: "Natural voice is turned off." });
  const parsed = z.object({ text: z.string().min(1).max(speechMaxChars) }).safeParse(request.body);
  if (!parsed.success) return reply.code(400).send({ error: `Send text of 1 to ${speechMaxChars} characters.` });
  touch();
  const spokeAt = Date.now();
  try {
    const { audio, cached } = await speech.speak(parsed.data.text);
    console.log(`speak: ${Date.now() - spokeAt}ms${cached ? " (cached)" : ""}`);
    return reply.header("Content-Type", "audio/wav").header("Cache-Control", "no-store").send(audio);
  } catch (error) {
    if (error instanceof SpeechError) return reply.code(error.status).send({ error: error.message });
    throw error;
  }
});

app.get("/api/limits", async () => ({
  attachmentChars: attachmentLimits.maxChars,
  attachmentCount: attachmentLimits.maxCount,
  messageChars: 4000,
  pdfBytes: pdfMaxBytes,
  naturalVoice: config.speech.enabled && config.hasGeminiKey,
  transcribe: config.hasGeminiKey || config.hasGroqKey,
}));

app.get("/api/conversations", async (request) => {
  const userId = profileOf(request.headers["x-profile"]);
  return { profile: userId, conversations: listConversations(userId, 40) };
});

app.get("/api/conversations/:id", async (request, reply) => {
  const userId = profileOf(request.headers["x-profile"]);
  const { id } = request.params as { id: string };
  if (!idPattern.test(id)) return reply.code(400).send({ error: "invalid id" });
  const messages = conversationTurns(userId, id).map((t) => {
    const split = t.role === "user" ? splitMessage(t.content) : { message: t.content, attachments: [] as string[] };
    return {
      role: t.role,
      content: split.message,
      attachments: split.attachments,
      createdAt: t.created_at,
      sources: t.sources_json ? JSON.parse(t.sources_json) : [],
    };
  });
  return { id, messages };
});

app.post("/api/chat", async (request, reply) => {
  const parsed = body.safeParse(request.body);
  if (!parsed.success) {
    return reply.code(400).send({ error: "invalid body" });
  }
  touch();
  const userId = profileOf(request.headers["x-profile"]);
  const { conversationId } = parsed.data;
  const attachments = parsed.data.attachments ?? [];
  const message = parsed.data.message.trim();
  if (!message && !attachments.length) return reply.code(400).send({ error: "empty message" });
  const attachmentError = checkAttachments(attachments);
  if (attachmentError) return reply.code(413).send({ error: attachmentError });
  const stored = composeMessage(message, attachments);
  const timezone = safeTimezone(parsed.data.timezone);
  const now = new Date();
  const startedAt = Date.now();
  let firstTokenMs: number | null = null;
  let steps = 0;
  let compares = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  const session = createSession();

  reply.raw.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });

  const send = (event: object) => reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
  send({ type: "status", text: "Thinking…" });
  const slowTimer = setTimeout(() => {
    if (firstTokenMs === null) send({ type: "status", text: "Still working. The model is slower than usual right now." });
  }, 6000);
  let memoryMs = 0;
  let prefetchMs = 0;

  let answer = "";
  let failed = false;
  let windowStart: Date | null = null;
  const known = new Set<string>();
  let memoryUrls: string[] = [];
  let prefetched = 0;
  const registry = new Map<string, Source>();

  try {
    const memoryStart = Date.now();
    const memory = await buildMemoryPack({ userId, conversationId, text: message || "attached text", now, timezone });
    memoryMs = Date.now() - memoryStart;
    windowStart = memory.windows.map((w) => new Date(w.from)).sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
    addTurn(userId, conversationId, "user", stored, null, now.toISOString());

    if (process.env.DEBUG_MEMORY) {
      console.log("memory:", { ...memory.signals, turns: memory.turnCount, claims: memory.claimCount, tokens: memory.tokens });
    }
    if (memory.turnCount || memory.claimCount) {
      send({
        type: "status",
        text: `Recalled ${memory.turnCount} past message${memory.turnCount === 1 ? "" : "s"} and ${memory.claimCount} stored fact${memory.claimCount === 1 ? "" : "s"}`,
      });
    }

    const history: ModelMessage[] = recentTurns(userId, conversationId, 12).map((t) => ({
      role: t.role,
      content: t.content,
    }));

    const memoryText = neutralizeMarkers(memory.text);
    memoryUrls = memoryText.match(/https?:\/\/[^\s)\]]+/g) ?? [];
    let evidence = "";
    if (config.search.prefetchEnabled) {
      const prefetchStart = Date.now();
      const pre = await prefetchEvidence({ claims: memory.claims, question: message, session, registry, known, max: config.search.prefetchMax, deadlineMs: config.search.prefetchDeadlineMs });
      prefetchMs = Date.now() - prefetchStart;
      if (pre) {
        prefetched = pre.queries;
        evidence = neutralizeMarkers(pre.text);
        if (pre.answered > 0) send({ type: "status", text: `Checked ${pre.answered} source${pre.answered === 1 ? "" : "s"} for your earlier answers` });
      }
    }
    const result = runAgent({ messages: history, registry, memory: memoryText, now, timezone, language: selectedLanguage(parsed.data.language), userId, known, session, evidence });

    for await (const part of result.fullStream) {
      if (part.type === "text-delta") {
        if (firstTokenMs === null) firstTokenMs = Date.now() - startedAt;
        answer += part.text;
        send({ type: "delta", text: part.text });
      } else if (part.type === "finish-step") {
        steps++;
        inputTokens += part.usage?.inputTokens ?? 0;
        outputTokens += part.usage?.outputTokens ?? 0;
      } else if (part.type === "tool-call") {
        if (part.toolName !== "web_search") compares++;
        if (part.toolName === "web_search") {
          const input = part.input as { query?: string };
          send({ type: "status", text: `Searching: ${input.query ?? ""}` });
        } else {
          send({ type: "status", text: "Comparing with earlier answers" });
        }
      } else if (part.type === "error") {
        failed = true;
        const err = part.error;
        console.error("model error:", err);
        send({ type: "error", message: err instanceof Error ? err.message : String(err) });
      }
    }
  } catch (error) {
    failed = true;
    console.error("request failed:", error);
    const text = error instanceof Error ? error.message : "unknown error";
    send({ type: "error", message: text });
  }

  clearTimeout(slowTimer);
  if (!failed && answer) {
    const all = [...registry.values()];
    const audited = auditCitations(scrubInternal(answer), all, { sinceDate: windowStart, now, known: [...known] });
    for (const r of audited.rejections) console.log(`citation rejected [${r.id}]: ${r.reason} | ${r.segment.slice(0, 120)}`);
    const guarded = stripUnknownUrls(audited.text, [...all.map((x) => x.url), ...memoryUrls]);
    if (guarded.removed) console.log(`removed ${guarded.removed} unknown link(s) from the answer`);
    answer = guarded.text;
    const notice = unverifiedNotice(session);
    if (notice) answer = `${answer}\n\n${notice}`;
    send({ type: "final", text: answer });
    const cited = citedIds(answer);
    const sources = all.filter((s) => cited.has(s.id));
    const saidAt = new Date().toISOString();
    addTurnWithJobs(
      userId,
      conversationId,
      "assistant",
      answer,
      sources.length ? JSON.stringify(sources.map(publicSource)) : null,
      saidAt,
      (turnId) =>
        all.length
          ? [{ type: "extract_claims", payload: { userId, turnId, saidAt, question: message, answer, sources: all } }]
          : [],
    );
    send({ type: "sources", sources: sources.map(publicSource) });
    const metrics = { ...buildMetrics({ firstTokenMs, totalMs: Date.now() - startedAt, steps, compares, inputTokens, outputTokens, session }), prefetched, memoryMs, prefetchMs };
    console.log("metrics:", metrics);
    send({ type: "metrics", ...metrics });
    send({ type: "done" });
  }
  touch();
  reply.raw.end();
  return reply;
});

if (!config.hasLlmKey) {
  console.warn(config.provider === "groq" ? "GROQ_API_KEY is not set" : "GOOGLE_GENERATIVE_AI_API_KEY is not set");
}

process.on("unhandledRejection", (reason) => console.error("unhandled rejection:", reason));
process.on("uncaughtException", (error) => console.error("uncaught exception:", error));

startWorker();
await app.listen({ port: config.port, host: "0.0.0.0" });
console.log(`Chronos running on http://localhost:${config.port}`);
console.log(`Auto mic transcription: ${useGeminiForSpeech ? "Gemini" : config.hasGroqKey ? "Groq Whisper" : "off"}`);
if (config.provider === "groq" && config.hasGroqKey) {
  const key = await checkGroqKey(process.env.GROQ_API_KEY, [config.groqModel, config.groqTranscribeModel]);
  const models = "models" in key ? (key.models ?? []) : [];
  if (key.ok && models.length) {
    const picked = pickGroqModels(models, config.groqModel, config.groqTranscribeModel, config.groqTranscribeFallback);
    if (picked.chat !== config.groqModel) console.log(`Groq: ${config.groqModel} is not available to this key, using ${picked.chat} for chat`);
    config.groqModel = picked.chat;
    if (picked.transcribe !== config.groqTranscribeModel) console.log(`Groq: using ${picked.transcribe} for transcription`);
    config.groqTranscribeModel = picked.transcribe;
    config.groqTranscribeFallback = picked.fallback;
    groqTranscriber.setModels(picked.transcribe, picked.fallback);
    console.log(`Groq key check: Groq key accepted. Chat model: ${config.groqModel}. Transcription: ${config.groqTranscribeModel}.`);
  } else {
    console.error(`Groq key check: ${key.message}`);
  }
}
if (config.hasGeminiKey) {
  const key = await checkGeminiKey(process.env.GOOGLE_GENERATIVE_AI_API_KEY);
  (key.ok ? console.log : console.error)(`Gemini key check: ${key.message}`);
}
