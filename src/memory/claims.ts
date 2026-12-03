import { chatModel, structuredOptions } from "../llm.js";
import { generateObject } from "ai";
import { z } from "zod";
import { config } from "../config.js";
import { addClaims, hasClaimsForTurn, type NewClaim } from "./db.js";
import { supportsValue } from "../agent/compare.js";

export type StoredSource = {
  id: number;
  title: string;
  url: string;
  publishedDate: string | null;
  snippet: string;
};

export type ExtractPayload = {
  userId: string;
  turnId: number;
  saidAt: string;
  question: string;
  answer: string;
  sources: StoredSource[];
};

const schema = z.object({
  claims: z
    .array(
      z.object({
        subject: z.string().describe("The product, company or thing the fact is about"),
        attribute: z.string().describe("What was stated, for example price, free tier, latest version, release"),
        value: z.string().describe("The stated value with units, copied from the answer"),
        source_id: z.number().int().nullable().describe("The [n] citation id that supports it, or null"),
      }),
    )
    .max(14),
});

export async function extractAndStoreClaims(payload: ExtractPayload) {
  if (!payload.sources.length || payload.answer.length < 40) return 0;
  if (hasClaimsForTurn(payload.turnId)) return 0;

  const { object } = await generateObject({
    model: chatModel(),
    schema,
    providerOptions: structuredOptions(config.thinking === "auto" ? "low" : config.thinking),
    prompt: [
      "Extract the concrete, checkable facts that the ANSWER states (prices, plan limits, versions, release dates, features, names of current office holders).",
      "Only include facts that appear in the ANSWER. Skip opinions, advice and vague statements. Return an empty list if there are none.",
      "The answer may be in any language. Write subject and attribute in English so they can be searched; keep value exactly as the answer states it.",
      "Use the citation id in square brackets next to the fact as source_id when present.",
      `QUESTION: ${payload.question}`,
      `ANSWER: ${payload.answer}`,
    ].join("\n"),
  });

  const byId = new Map(payload.sources.map((s) => [s.id, s]));
  const rows: NewClaim[] = [];
  for (const c of object.claims) {
    const value = c.value.trim();
    if (!value || !c.subject.trim() || !supportsValue(value, payload.answer)) continue;
    const source = c.source_id != null ? byId.get(c.source_id) : undefined;
    rows.push({
      subject: c.subject.trim(),
      attribute: c.attribute.trim(),
      value,
      sourceUrl: source?.url ?? null,
      sourcePublished: source?.publishedDate ?? null,
      evidence: source && supportsValue(value, source.snippet) ? "supported" : "stated",
    });
  }
  if (rows.length) addClaims(payload.userId, payload.turnId, payload.saidAt, rows);
  return rows.length;
}
