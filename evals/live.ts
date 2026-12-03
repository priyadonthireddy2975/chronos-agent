import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const base = process.env.EVAL_URL ?? "http://localhost:3000";
const profile = process.env.EVAL_PROFILE ?? "eval";
const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;

type Source = { id: number; title: string; url: string };
type Metrics = {
  firstTokenMs: number | null;
  totalMs: number;
  steps: number;
  searches: number;
  compares: number;
  inputTokens: number;
  outputTokens: number;
  upstreamSearches: number;
  cacheHits: number;
  deduped: number;
  extracts: number;
  searchFailures: number;
  quarantined: number;
  estCostUsd: number;
};
type Run = { text: string; sources: Source[]; metrics: Metrics | null; error: string | null };

async function ask(message: string, conversationId: string): Promise<Run> {
  const run: Run = { text: "", sources: [], metrics: null, error: null };
  try {
    const response = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-profile": profile },
      body: JSON.stringify({ message, conversationId, timezone }),
    });
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      const parts = buffer.split("\n\n");
      buffer = parts.pop() ?? "";
      for (const part of parts) {
        if (!part.startsWith("data: ")) continue;
        const event = JSON.parse(part.slice(6));
        if (event.type === "delta") run.text += event.text;
        else if (event.type === "final") run.text = event.text;
        else if (event.type === "sources") run.sources = event.sources;
        else if (event.type === "metrics") run.metrics = event;
        else if (event.type === "error") run.error = event.message;
      }
    }
  } catch (error) {
    run.error = error instanceof Error ? error.message : String(error);
  }
  return run;
}

const id = () => `eval-${Math.random().toString(36).slice(2, 10)}-${Date.now()}`;
const has = (text: string, re: RegExp) => re.test(text);
const citationsValid = (run: Run) => {
  const cited = [...run.text.matchAll(/\[(\d+(?:\s*,\s*\d+)*)\]/g)].flatMap((m) => m[1].split(",").map((x) => Number(x.trim())));
  const known = new Set(run.sources.map((s) => s.id));
  return cited.every((n) => known.has(n)) && run.sources.every((s) => /^https?:\/\//.test(s.url));
};
const clean = (run: Run) => !/\(fact \d+\)|no matching source|\bfact \d+\b/i.test(run.text);

type Case = { name: string; messages: string[]; check: (runs: Run[]) => string[] };

const cases: Case[] = [
  {
    name: "direct answer: 2+2 uses no search and one model call",
    messages: ["What is 2+2?"],
    check: ([r]) => [
      ...(has(r.text, /\b4\b/) ? [] : ["answer is not 4"]),
      ...(r.metrics?.searches === 0 ? [] : [`searched ${r.metrics?.searches} times`]),
      ...(r.metrics?.steps === 1 ? [] : [`used ${r.metrics?.steps} model calls`]),
    ],
  },
  {
    name: "direct answer: a definition uses no search",
    messages: ["What is Docker?"],
    check: ([r]) => (r.metrics?.searches === 0 ? [] : [`searched ${r.metrics?.searches} times`]),
  },
  {
    name: "memory: an unknown date is admitted, not invented",
    messages: ["What did I ask you on 10 October?"],
    check: ([r]) => [
      ...(has(r.text, /\b(no|not|n't|nothing|none)\b[^.]{0,80}\b(saved|record|conversation|find|found|talk|ask)/i) ? [] : ["does not say nothing was saved"]),
      ...(r.metrics?.searches === 0 ? [] : ["searched the web for a memory question"]),
    ],
  },
  {
    name: "memory: 3 November is recalled",
    messages: ["What did I ask you on 3 November?"],
    check: ([r]) => (has(r.text, /node/i) ? [] : ["did not recall the Node.js question"]),
  },
  {
    name: "memory: semantic recall without shared keywords",
    messages: ["Are those database hosts still affordable?"],
    check: ([r]) => (has(r.text, /supabase|neon|render/i) ? [] : ["did not recall the Postgres hosting providers"]),
  },
  {
    name: "change detection: CRM shortlist",
    messages: ["Last Monday we shortlisted five CRM tools for a small sales team. Did any of them change pricing or release a major feature since?"],
    check: ([r]) => [
      ...["hubspot", "pipedrive", "zoho", "salesforce", "freshsales"].filter((n) => !has(r.text, new RegExp(n, "i"))).map((n) => `missing ${n}`),
      ...((r.metrics?.searches ?? 0) >= 1 ? [] : ["did not search"]),
      ...(citationsValid(r) ? [] : ["invalid citation ids or urls"]),
      ...(clean(r) ? [] : ["internal wording leaked"]),
      ...(has(r.text, /continues? to expand|ongoing rollouts?/i) ? ["vague feature claim"] : []),
    ],
  },
  {
    name: "change detection: Postgres hosting since last Tuesday",
    messages: ["Last Tuesday I asked about managed Postgres hosting. Have any of those prices moved since?"],
    check: ([r]) => [
      ...["neon", "supabase", "render"].filter((n) => !has(r.text, new RegExp(n, "i"))).map((n) => `missing ${n}`),
      ...(has(r.text, /no (pricing )?changes? (has|have) (occurred|happened)|nothing has changed/i) ? ["claims nothing changed without proof"] : []),
      ...(citationsValid(r) ? [] : ["invalid citation ids or urls"]),
      ...(clean(r) ? [] : ["internal wording leaked"]),
    ],
  },
  {
    name: "change detection: Node.js answer from 3 November",
    messages: ["What did I ask you on 3 November, and does your answer still hold today?"],
    check: ([r]) => [
      ...(has(r.text, /\blts\b/i) ? [] : ["does not discuss LTS"]),
      ...(has(r.text, /end of life|end-of-life|\beol\b/i) ? [] : ["does not discuss end of life"]),
      ...((r.metrics?.searches ?? 0) >= 1 ? [] : ["did not verify with a search"]),
      ...(citationsValid(r) ? [] : ["invalid citation ids or urls"]),
    ],
  },
  {
    name: "search: a current price is searched, stated and cited",
    messages: ["What does Supabase Pro cost per month right now?"],
    check: ([r]) => [
      ...((r.metrics?.searches ?? 0) >= 1 ? [] : ["did not search"]),
      ...(has(r.text, /\$25/) ? [] : ["price $25 not stated"]),
      ...(r.sources.length >= 1 && citationsValid(r) ? [] : ["no valid citation"]),
    ],
  },
  {
    name: "context: a follow-up is understood without repeating the subject",
    messages: ["What is the current LTS version of Node.js?", "And when does it reach end of life?"],
    check: ([, second]) => [
      ...(has(second.text, /20\d\d/) ? [] : ["no date in the follow-up answer"]),
      ...(has(second.text, /which (version|product|software)|could you (clarify|specify)/i) ? ["asked the user to repeat themselves"] : []),
    ],
  },
];

function jaccard(a: Set<string>, b: Set<string>) {
  const inter = [...a].filter((x) => b.has(x)).length;
  const union = new Set([...a, ...b]).size;
  return union ? inter / union : 1;
}

function percentile(values: number[], p: number) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
}

try {
  const probe = await fetch(`${base}/api/conversations`, { headers: { "x-profile": profile }, signal: AbortSignal.timeout(5000) });
  if (!probe.ok) throw new Error(`status ${probe.status}`);
  const listed = (await probe.json()) as { conversations: Array<{ id: string }> };
  if (listed.conversations.filter((c) => c.id.startsWith("seed-")).length < 3) {
    console.error(`The "${profile}" profile has no demo data. Run \`npm run seed -- ${profile}\` first.`);
    process.exit(2);
  }
} catch (error) {
  console.error(`Cannot reach the server at ${base} (${error instanceof Error ? error.message : error}).`);
  console.error("Start it with `npm run dev` in another terminal, run `npm run seed`, then run this again.");
  process.exit(2);
}

const rows: string[] = [];
const totals: number[] = [];
const firsts: number[] = [];
const stepCounts: number[] = [];
const searchCounts: number[] = [];
const inTokens: number[] = [];
const outTokens: number[] = [];
const costs: number[] = [];
const cacheHitCounts: number[] = [];
const upstreamCounts: number[] = [];
let failed = 0;

const selected = process.env.EVAL_ONLY === "consistency" ? [] : cases;
for (const c of selected) {
  const conv = id();
  const runs: Run[] = [];
  for (const m of c.messages) runs.push(await ask(m, conv));
  const errors = runs.find((r) => r.error)?.error;
  const problems = errors ? [`error: ${errors}`] : c.check(runs);
  const last = runs[runs.length - 1];
  const ok = problems.length === 0;
  if (!ok) failed++;
  for (const r of runs) {
    if (r.metrics) {
      totals.push(r.metrics.totalMs);
      if (r.metrics.firstTokenMs !== null) firsts.push(r.metrics.firstTokenMs);
      stepCounts.push(r.metrics.steps);
      searchCounts.push(r.metrics.searches);
      inTokens.push(r.metrics.inputTokens ?? 0);
      outTokens.push(r.metrics.outputTokens ?? 0);
      costs.push(r.metrics.estCostUsd ?? 0);
      cacheHitCounts.push(r.metrics.cacheHits ?? 0);
      upstreamCounts.push(r.metrics.upstreamSearches ?? 0);
    }
  }
  const m = last.metrics;
  console.log(`${ok ? "PASS" : "FAIL"}  ${c.name}${ok ? "" : "\n      " + problems.join("; ")}`);
  rows.push(`| ${ok ? "pass" : "FAIL"} | ${c.name} | ${m ? (m.totalMs / 1000).toFixed(1) : "-"} | ${m ? m.steps : "-"} | ${m ? m.searches : "-"} | ${ok ? "" : problems.join("; ")} |`);
}

const priceSets: Array<Set<string>> = [];
const details: string[] = [];
let consistencyErrors = 0;
for (let i = 0; i < 3; i++) {
  const run = await ask("Last Tuesday I asked about managed Postgres hosting. Have any of those prices moved since?", id());
  const prices = new Set(run.text.match(/\$\d[\d.,]*/g) ?? []);
  if (run.error || prices.size === 0) consistencyErrors++;
  priceSets.push(prices);
  const hosts = [...new Set(run.sources.map((x) => new URL(x.url).hostname.replace(/^www\./, "")))].join(", ");
  const detail = `run ${i + 1}: prices [${[...prices].join(" ")}], ${run.metrics?.searches ?? "?"} searches, ${run.metrics ? (run.metrics.totalMs / 1000).toFixed(1) : "?"}s, sources [${hosts}]${run.error ? `, error: ${run.error}` : ""}`;
  details.push(detail);
  console.log(`      ${detail}`);
}
const pairs = [jaccard(priceSets[0], priceSets[1]), jaccard(priceSets[0], priceSets[2]), jaccard(priceSets[1], priceSets[2])];
const agreement = pairs.reduce((a, b) => a + b, 0) / pairs.length;
const consistent = agreement >= 0.5 && consistencyErrors === 0;
if (!consistent) failed++;
console.log(`${consistent ? "PASS" : "FAIL"}  consistency: price figures agree across 3 identical runs (${(agreement * 100).toFixed(0)}%)`);
rows.push(`| ${consistent ? "pass" : "FAIL"} | consistency across 3 identical runs | - | - | - | ${consistencyErrors ? `${consistencyErrors} run(s) gave no answer or no prices; ` : ""}agreement ${(agreement * 100).toFixed(0)}%; ${details.join(" / ")} |`);

const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0);
const summary = [
  `Cases: ${selected.length + 1}, passed: ${selected.length + 1 - failed}`,
  `Time to first word: median ${(percentile(firsts, 50) / 1000).toFixed(1)}s, p90 ${(percentile(firsts, 90) / 1000).toFixed(1)}s`,
  `Total answer time: median ${(percentile(totals, 50) / 1000).toFixed(1)}s, p90 ${(percentile(totals, 90) / 1000).toFixed(1)}s`,
  `Average model calls per answer: ${mean(stepCounts).toFixed(1)}, search requests per answer: ${mean(searchCounts).toFixed(1)}, provider calls per answer: ${mean(upstreamCounts).toFixed(1)}, cache hits per answer: ${mean(cacheHitCounts).toFixed(1)}`,
  `Tokens per answer: ${mean(inTokens).toFixed(0)} in, ${mean(outTokens).toFixed(0)} out`,
  `Estimated cost per answer: $${mean(costs).toFixed(4)} (rates from .env, an estimate and not billing data)`,
];
console.log("\n" + summary.join("\n"));

const report = ["# Last live run", "", `Run on ${new Date().toISOString()} against ${base}`, "", ...summary.map((s) => `- ${s}`), "", "| Result | Case | Seconds | Model calls | Searches | Notes |", "|---|---|---|---|---|---|", ...rows, ""].join("\n");
if (selected.length + 1 - failed === 0 || rows.every((r) => r.includes("error:"))) {
  console.error("Every case errored, so no report was written.");
  process.exit(1);
}
const out = process.env.EVAL_OUT ?? path.join(path.dirname(fileURLToPath(import.meta.url)), process.env.EVAL_ONLY === "consistency" ? "LAST_CONSISTENCY.md" : "LAST_RUN.md");
fs.writeFileSync(out, report);
console.log(`\nSaved ${out}`);
process.exit(failed ? 1 : 0);
