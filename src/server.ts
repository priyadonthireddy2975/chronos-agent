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
import { buildMetrics, unverifiedNotice } from "./metrics.js";
import { neutralizeMarkers, stripUnknownUrls } from "./safety.js";

const idPattern = /^[A-Za-z0-9_-]{8,80}$/;
const profilePattern = /^[a-z0-9_-]{1,40}$/;

const body = z.object({
  message: z.string().min(1).max(4000),
  conversationId: z.string().regex(idPattern),
  timezone: z.string().optional(),
});

function profileOf(header: unknown) {
  const value = typeof header === "string" ? header.trim().toLowerCase() : "";
  return profilePattern.test(value) ? value : config.defaultProfile;
}

const app = Fastify({ logger: false });
const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
await app.register(fastifyStatic, { root: publicDir });

app.get("/api/conversations", async (request) => {
  const userId = profileOf(request.headers["x-profile"]);
  return { profile: userId, conversations: listConversations(userId, 40) };
});

app.get("/api/conversations/:id", async (request, reply) => {
  const userId = profileOf(request.headers["x-profile"]);
  const { id } = request.params as { id: string };
  if (!idPattern.test(id)) return reply.code(400).send({ error: "invalid id" });
  const messages = conversationTurns(userId, id).map((t) => ({
    role: t.role,
    content: t.content,
    createdAt: t.created_at,
    sources: t.sources_json ? JSON.parse(t.sources_json) : [],
  }));
  return { id, messages };
});

app.post("/api/chat", async (request, reply) => {
  const parsed = body.safeParse(request.body);
  if (!parsed.success) {
    return reply.code(400).send({ error: "invalid body" });
  }
  const userId = profileOf(request.headers["x-profile"]);
  const { message, conversationId } = parsed.data;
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

  let answer = "";
  let failed = false;
  let windowStart: Date | null = null;
  const known = new Set<string>();
  let memoryUrls: string[] = [];
  const registry = new Map<string, Source>();

  try {
    const memory = await buildMemoryPack({ userId, conversationId, text: message, now, timezone });
    windowStart = memory.windows.map((w) => new Date(w.from)).sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
    addTurn(userId, conversationId, "user", message, null, now.toISOString());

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
    const result = runAgent({ messages: history, registry, memory: memoryText, now, timezone, userId, known, session });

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
    const metrics = buildMetrics({ firstTokenMs, totalMs: Date.now() - startedAt, steps, compares, inputTokens, outputTokens, session });
    console.log("metrics:", metrics);
    send({ type: "metrics", ...metrics });
    send({ type: "done" });
  }
  reply.raw.end();
  return reply;
});

if (!config.hasGeminiKey) {
  console.warn("GOOGLE_GENERATIVE_AI_API_KEY is not set");
}

process.on("unhandledRejection", (reason) => console.error("unhandled rejection:", reason));
process.on("uncaughtException", (error) => console.error("uncaught exception:", error));

startWorker();
await app.listen({ port: config.port, host: "0.0.0.0" });
console.log(`Chronos running on http://localhost:${config.port}`);
