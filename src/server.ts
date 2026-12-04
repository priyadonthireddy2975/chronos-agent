import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { ModelMessage } from "ai";
import { config } from "./config.js";
import { runAgent, publicSource, type Source } from "./agent.js";
import { addTurnWithJobs, addUserTurn, attachmentSummaryByTurn, attachmentTextsByTurn, conversationTurns, listConversations, recentTurns } from "./memory/db.js";
import { buildAttachmentContext } from "./attachment-context.js";
import { buildMemoryPack } from "./memory/retrieve.js";
import { safeTimezone } from "./time.js";
import { startWorker } from "./jobs/worker.js";
import { auditCitations, citedIds, scrubInternal } from "./citations.js";
import { mergeConsecutive } from "./history.js";
import { createRateLimiter } from "./ratelimit.js";
import { friendlyError, logLine } from "./errors.js";
import { dominantScript } from "./text.js";
import { createSession } from "./search/session.js";
import { prefetchEvidence } from "./search/prefetch.js";
import { buildMetrics, unverifiedNotice } from "./metrics.js";
import { neutralizeMarkers, stripUnknownUrls } from "./safety.js";
import { inputLanguageHint, languageSetting, selectedLanguage } from "./lang.js";
import { touch } from "./activity.js";
import { checkGeminiKey, checkGroqKey, checkTavilyKey, pickGroqModels } from "./keycheck.js";
import { createGroqTranscriber, createTranscriber, TranscribeError, transcribeMaxBytes } from "./transcribe.js";
import { imageToText, imageMaxBytes, imageTypes } from "./ocr.js";
import { sarvamSynthesize } from "./sarvam.js";
import { createSpeechService, SpeechError, validateSpeechModel, speechMaxChars } from "./speech.js";
import { ExtractError, pdfMaxBytes, pdfToText } from "./extract.js";
import { attachmentLimits, attachmentStub, checkAttachments, plainContent, splitMessage } from "./attachments.js";

const idPattern = /^[A-Za-z0-9_-]{8,80}$/;
const profilePattern = /^[a-z0-9_-]{1,40}$/;

const body = z.object({
  message: z.string().max(4000),
  attachments: z.array(z.string().min(1)).max(attachmentLimits.maxCount).optional(),
  conversationId: z.string().regex(idPattern),
  timezone: z.string().optional(),
  language: z.string().regex(languageSetting).optional(),
});

function parseSources(raw: string | null) {
  if (!raw) return [];
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function profileOf(header: unknown) {
  const value = typeof header === "string" ? header.trim().toLowerCase() : "";
  return profilePattern.test(value) ? value : config.defaultProfile;
}

const chatLimiter = createRateLimiter(config.chatPerMinute);
const app = Fastify({ logger: false });
app.setErrorHandler((error: { statusCode?: number; message?: string }, _request, reply) => {
  const status = error.statusCode ?? 500;
  if (status === 413) return reply.code(413).send({ error: "That file or message is too large." });
  if (status >= 400 && status < 500) return reply.code(status).send({ error: "The request was not valid." });
  logLine("server error", error);
  return reply.code(500).send({ error: "Something went wrong on the server. Try again." });
});
const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
await app.register(fastifyStatic, { root: publicDir });

app.addContentTypeParser("application/pdf", { parseAs: "buffer", bodyLimit: pdfMaxBytes }, (_request, payload, done) => done(null, payload));

app.post("/api/extract", { bodyLimit: pdfMaxBytes }, async (request, reply) => {
  if (!Buffer.isBuffer(request.body)) return reply.code(415).send({ error: "Send the file as application/pdf." });
  try {
    return await pdfToText(new Uint8Array(request.body));
  } catch (error) {
    if (error instanceof ExtractError && error.reason === "no-text" && config.hasGeminiKey) {
      const allowed = ocrLimiter.take(profileOf(request.headers["x-profile"]));
      if (!allowed.ok) return reply.code(429).send({ error: `Too many scans. Wait ${allowed.retryAfterSec} seconds.` });
      try {
        return await imageToText(new Uint8Array(request.body), "application/pdf", { apiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY, model: config.ocrModel });
      } catch (ocrError) {
        if (ocrError instanceof ExtractError) return reply.code(ocrError.status).send({ error: ocrError.message });
        throw ocrError;
      }
    }
    if (error instanceof ExtractError) return reply.code(error.status).send({ error: error.message });
    throw error;
  }
});

const speechModel = validateSpeechModel(config.speech.model);
const useSarvam = Boolean(config.sarvam.key);
const speech = useSarvam
  ? createSpeechService({ apiKey: config.sarvam.key, model: `sarvam:${config.sarvam.model}`, voice: config.sarvam.speaker, synthesizeImpl: (text) => sarvamSynthesize(text, { apiKey: config.sarvam.key, model: config.sarvam.model, speaker: config.sarvam.speaker }) })
  : createSpeechService({ apiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY, model: config.speech.model, voice: config.speech.voice });
const ocrLimiter = createRateLimiter(20);
for (const type of imageTypes) app.addContentTypeParser(type, { parseAs: "buffer", bodyLimit: imageMaxBytes }, (_request, payload, done) => done(null, payload));

app.post("/api/extract-image", { bodyLimit: imageMaxBytes }, async (request, reply) => {
  const mime = String(request.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (!Buffer.isBuffer(request.body) || !imageTypes.has(mime)) return reply.code(415).send({ error: "Send a PNG, JPEG, WebP or HEIC image." });
  const allowed = ocrLimiter.take(profileOf(request.headers["x-profile"]));
  if (!allowed.ok) return reply.code(429).send({ error: `Too many photos. Wait ${allowed.retryAfterSec} seconds.` });
  touch();
  try {
    return await imageToText(new Uint8Array(request.body), mime, { apiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY, model: config.ocrModel });
  } catch (error) {
    if (error instanceof ExtractError) return reply.code(error.status).send({ error: error.message });
    throw error;
  }
});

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
  naturalVoice: config.speech.enabled && (useSarvam || (config.hasGeminiKey && speechModel.ok)),
  voiceLanguages: useSarvam ? ["en", "hi", "te"] : ["te"],
  voiceProvider: useSarvam ? "sarvam" : "gemini",
  imageBytes: imageMaxBytes,
  images: config.hasGeminiKey,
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
  const texts = attachmentTextsByTurn(userId, id);
  const messages = conversationTurns(userId, id).map((t) => {
    const stored = t.role === "user" ? (texts.get(t.id) ?? []) : [];
    const legacy = t.role === "user" && !stored.length ? splitMessage(t.content) : null;
    const split = legacy ?? { message: t.content, attachments: stored };
    return {
      role: t.role,
      content: split.message,
      attachments: split.attachments,
      createdAt: t.created_at,
      sources: parseSources(t.sources_json),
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
  const allowed = chatLimiter.take(userId);
  if (!allowed.ok) return reply.code(429).header("Retry-After", String(allowed.retryAfterSec)).send({ error: `Too many messages. Wait ${allowed.retryAfterSec} seconds and try again.` });
  const { conversationId } = parsed.data;
  const attachments = parsed.data.attachments ?? [];
  const message = parsed.data.message.trim().replaceAll('<attachment index="', '<attachment index ="');
  if (!message && !attachments.length) return reply.code(400).send({ error: "empty message" });
  const attachmentError = checkAttachments(attachments);
  if (attachmentError) return reply.code(413).send({ error: attachmentError });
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

  const controller = new AbortController();
  reply.raw.on("close", () => {
    if (!reply.raw.writableEnded) controller.abort();
  });
  const send = (event: object) => {
    if (reply.raw.destroyed || reply.raw.writableEnded) return;
    reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
  };
  send({ type: "status", text: "Thinking…" });
  let searching = 0;
  const slowTimer = setTimeout(() => {
    if (firstTokenMs === null && !searching) send({ type: "status", text: "Still working…" });
  }, 9000);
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
    const userTurnId = addUserTurn(userId, conversationId, message, attachments, now.toISOString());

    if (process.env.DEBUG_MEMORY) {
      console.log("memory:", { ...memory.signals, turns: memory.turnCount, claims: memory.claimCount, tokens: memory.tokens });
    }
    if (memory.turnCount || memory.claimCount) {
      send({
        type: "status",
        text: `Recalled ${memory.turnCount} past message${memory.turnCount === 1 ? "" : "s"} and ${memory.claimCount} stored fact${memory.claimCount === 1 ? "" : "s"}`,
      });
    }

    const summaries = attachmentSummaryByTurn(userId, conversationId);
    const history: ModelMessage[] = mergeConsecutive(
      recentTurns(userId, conversationId, 12).map((t) => {
        const attached = summaries.get(t.id);
        if (!attached) return { role: t.role, content: plainContent(t.content) };
        const stub = attachmentStub(attached.count, attached.chars, Boolean(t.content.trim()));
        return { role: t.role, content: t.content.trim() ? `${t.content}\n${stub}` : stub };
      }),
    ).map((t) => ({ role: t.role, content: t.content }));
    const attached = buildAttachmentContext({ userId, conversationId, message, currentTurnId: userTurnId, budgetChars: config.attachmentContextChars });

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
    if (controller.signal.aborted) throw new Error("cancelled");
    const fixedLanguage = selectedLanguage(parsed.data.language);
    const last = history[history.length - 1];
    if (fixedLanguage && last && last.role === "user" && typeof last.content === "string") {
      last.content = `${last.content}\n\n[Reply entirely in ${fixedLanguage.name}.]`;
    }
    const result = runAgent({ signal: controller.signal, languageHint: fixedLanguage ? "" : inputLanguageHint(message, attachments.join("\n")), attachments: attached.text, messages: history, registry, memory: memoryText, now, timezone, language: fixedLanguage, userId, known, session, evidence });

    for await (const part of result.fullStream) {
      if (controller.signal.aborted) break;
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
          searching++;
          send({ type: "status", text: `Searching: ${input.query ?? ""}` });
        } else {
          send({ type: "status", text: "Comparing with earlier answers" });
        }
      } else if (part.type === "error") {
        failed = true;
        const err = part.error;
        logLine("model error", err);
        send({ type: "error", message: friendlyError(err) });
      }
    }
  } catch (error) {
    failed = true;
    if (!controller.signal.aborted) logLine("request failed", error);
    send({ type: "error", message: friendlyError(error) });
  }

  clearTimeout(slowTimer);
  if (!failed && answer && !controller.signal.aborted) {
    const all = [...registry.values()];
    const audited = auditCitations(scrubInternal(answer), all, { sinceDate: windowStart, now, known: [...known] });
    for (const r of audited.rejections) console.log(`citation rejected [${r.id}]: ${r.reason} | ${r.segment.slice(0, 120)}`);
    const guarded = stripUnknownUrls(audited.text, [...all.map((x) => x.url), ...memoryUrls]);
    if (guarded.removed) console.log(`removed ${guarded.removed} unknown link(s) from the answer`);
    answer = guarded.text;
    const notice = unverifiedNotice(session, dominantScript(answer));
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
await app.listen({ port: config.port, host: config.host });
console.log(`Chronos running on http://localhost:${config.port}${config.host === "127.0.0.1" ? " (this computer only; set HOST=0.0.0.0 to allow your network)" : ` (listening on ${config.host})`}`);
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
if (useSarvam) console.log(`Voice: Sarvam (${config.sarvam.model}, ${config.sarvam.speaker}) for English, Hindi and Telugu`);
else if (!speechModel.ok && config.speech.enabled) console.error(speechModel.message);
if (process.env.TAVILY_API_KEY) {
  const tavily = await checkTavilyKey(process.env.TAVILY_API_KEY);
  (tavily.ok ? console.log : console.error)(`Tavily key check: ${tavily.message}`);
} else {
  console.error("Tavily key check: TAVILY_API_KEY is not set in .env, so web search will not work.");
}
if (config.hasGeminiKey) {
  const key = await checkGeminiKey(process.env.GOOGLE_GENERATIVE_AI_API_KEY);
  (key.ok ? console.log : console.error)(`Gemini key check: ${key.message}`);
}
