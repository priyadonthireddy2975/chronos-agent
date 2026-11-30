import Fastify from "fastify";
import fastifyStatic from "@fastify/static";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { config } from "./config.js";
import { runAgent } from "./agent.js";

const body = z.object({
  messages: z
    .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().min(1) }))
    .min(1),
});

const app = Fastify({ logger: false });
const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");
await app.register(fastifyStatic, { root: publicDir });

app.post("/api/chat", async (request, reply) => {
  const parsed = body.safeParse(request.body);
  if (!parsed.success) {
    return reply.code(400).send({ error: "invalid body" });
  }

  reply.raw.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });

  const send = (event: object) => reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);

  try {
    const result = runAgent(parsed.data.messages);
    let failed = false;
    for await (const part of result.fullStream) {
      if (part.type === "text-delta") {
        send({ type: "delta", text: part.text });
      } else if (part.type === "error") {
        failed = true;
        const err = part.error;
        send({ type: "error", message: err instanceof Error ? err.message : String(err) });
      }
    }
    if (!failed) send({ type: "done" });
  } catch (error) {
    const message = error instanceof Error ? error.message : "unknown error";
    send({ type: "error", message });
  }
  reply.raw.end();
  return reply;
});

if (!config.hasGeminiKey) {
  console.warn("GOOGLE_GENERATIVE_AI_API_KEY is not set");
}

await app.listen({ port: config.port, host: "0.0.0.0" });
console.log(`Chronos running on http://localhost:${config.port}`);
