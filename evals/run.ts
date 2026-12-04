import os from "node:os";
import path from "node:path";
import fs from "node:fs";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chronos-eval-"));
process.env.DB_PATH = path.join(dir, "eval.db");
process.env.GOOGLE_GENERATIVE_AI_API_KEY = "";

const db = await import("../src/memory/db.js");
const { config } = await import("../src/config.js");
const { resolveDates } = await import("../src/time.js");
const { buildMemoryPack } = await import("../src/memory/retrieve.js");
const { citedIds, auditCitations, scrubInternal } = await import("../src/citations.js");
const { assessTiming } = await import("../src/agent/timing.js");
const { buildVerdict } = await import("../src/agent/verdict.js");
const { runSearch } = await import("../src/agent/searchTool.js");
const { officialScore } = await import("../src/sources.js");
const { pickExcerpt } = await import("../src/tools/search.js");

type Case = { name: string; run: () => boolean | Promise<boolean> };
const cases: Case[] = [];
const test = (name: string, run: Case["run"]) => cases.push({ name, run });

const tz = "Asia/Kolkata";
const tuesday = new Date("2026-12-01T09:00:00Z");
const day = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: tz });

test("time: 'last Tuesday' resolves to 24 Nov", () => {
  const w = resolveDates("Last Tuesday I asked about Postgres", tuesday, tz);
  return w.length === 1 && day(w[0].from) === "2026-11-24";
});
test("time: 'On Monday' resolves to 30 Nov", () => {
  const w = resolveDates("On Monday we shortlisted 5 tools", tuesday, tz);
  return w.length === 1 && day(w[0].from) === "2026-11-30";
});
test("time: '3 November' resolves to 3 Nov", () => {
  const w = resolveDates("What did I ask you on 3 November?", tuesday, tz);
  return w.length === 1 && day(w[0].from) === "2026-11-03";
});
test("time: 'yesterday' just after local midnight is the previous local day", () => {
  const w = resolveDates("what did I ask yesterday", new Date("2026-12-01T19:00:00Z"), tz);
  return w.length === 1 && day(w[0].from) === "2026-12-01";
});
test("time: 'today' creates no window", () => resolveDates("what is the price today", tuesday, tz).length === 0);

type Src = { id: number; title: string; url: string; publishedDate: string | null; snippet: string };
const src = (id: number, title: string, url: string, snippet: string, publishedDate: string | null = null): Src => ({ id, title, url, publishedDate, snippet });

const recordedAt = "2026-11-24T04:00:00.000Z";
const claim = (subject: string, value: string, evidence = "stated") => ({ subject, attribute: "price", value, said_at: recordedAt, evidence });
const verdict = (c: ReturnType<typeof claim>, value: string | null, sourceId: number | null, effective: string | null, sources: Src[]) =>
  buildVerdict({ claim: c, currentValue: value, sourceId, effectiveDate: effective, sources, now: tuesday });

const knownNames = ["quillfin", "basic", "zorbex", "marrow"];
const audit = (text: string, sources: Src[], extra: object = {}) => auditCitations(text, sources, { known: knownNames, now: tuesday, ...extra });

const quillfinPage = src(1, "Quillfin Pricing", "https://quillfin.com/pricing", "Quillfin Basic costs $18 per month per seat.");

test("verdict: differing value with unknown effective date is DIFFERENCE_DETECTED, not CHANGED", () =>
  verdict(claim("Quillfin Basic", "$15 per month"), "$18 per month", 1, null, [quillfinPage]).status === "DIFFERENCE_DETECTED");
test("verdict: differing value effective inside the window is CHANGED", () =>
  verdict(claim("Quillfin Basic", "$15 per month"), "$18 per month", 1, "30 November 2026", [quillfinPage]).status === "CHANGED");
test("verdict: differing value effective before the earlier answer is DIFFERENCE_DETECTED and says outdated", () => {
  const v = verdict(claim("Quillfin Basic", "$15 per month"), "$18 per month", 1, "1 October 2026", [quillfinPage]);
  return v.status === "DIFFERENCE_DETECTED" && v.reason.includes("already outdated");
});
test("verdict: matching values are UNCHANGED", () =>
  verdict(claim("Quillfin Basic", "$18 per month"), "$18 per month", 1, null, [quillfinPage]).status === "UNCHANGED");
test("verdict: no source is UNVERIFIED", () => verdict(claim("Quillfin Basic", "$15 per month"), null, null, null, []).status === "UNVERIFIED");
test("verdict: currency mismatch is UNVERIFIED", () => {
  const eur = src(2, "Quillfin Pricing", "https://quillfin.com/pricing", "Quillfin Basic costs €18 per month.");
  return verdict(claim("Quillfin Basic", "$18 per month"), "€18 per month", 2, null, [eur]).status === "UNVERIFIED";
});
test("verdict: billing period mismatch is UNVERIFIED", () => {
  const yearly = src(3, "Quillfin Pricing", "https://quillfin.com/pricing", "Quillfin Basic costs $180 per year.");
  return verdict(claim("Quillfin Basic", "$15 per month"), "$180 per year", 3, null, [yearly]).status === "UNVERIFIED";
});
test("verdict: a source about a different entity is not accepted even if the value appears", () => {
  const other = src(4, "Zorbex Pricing", "https://zorbex.io/pricing", "Zorbex Starter costs $18 per month.");
  const v = verdict(claim("Quillfin Basic", "$15 per month"), "$18 per month", 4, "30 November 2026", [other]);
  return v.status === "UNVERIFIED" && v.source === null;
});
test("verdict: when another source still lists the earlier value the sources are reported as disagreeing", () => {
  const legacy = src(8, "Quillfin legacy tiers", "https://quillfin.com/docs/legacy", "Quillfin Basic legacy tier costs $18 per month.");
  const still = src(9, "Quillfin plans", "https://quillfin.com/plans", "Quillfin Basic starts at $15 per month.");
  const v = verdict(claim("Quillfin Basic", "$15 per month"), "$18 per month", 8, "30 November 2026", [legacy, still]);
  return v.status === "DIFFERENCE_DETECTED" && v.sources_disagree && v.reason.includes("Sources disagree");
});
test("verdict: with no conflicting source a confirmed change is still CHANGED", () => {
  const v = verdict(claim("Quillfin Basic", "$15 per month"), "$18 per month", 1, "30 November 2026", [quillfinPage]);
  return v.status === "CHANGED" && !v.sources_disagree;
});
test("scrub: internal fact numbers never reach the user", () =>
  scrubInternal("Quillfin differs from the $19 plan recorded last Tuesday (fact 11). Zorbex is fine (fact 13).") === "Quillfin differs from the $19 plan recorded last Tuesday. Zorbex is fine." && !/fact\s*\d/i.test(scrubInternal("see fact 12 above")));
test("verdict: official site is preferred over a third-party article", () => {
  const blog = src(5, "Quillfin pricing explained", "https://reviewsite.example/quillfin-pricing", "Quillfin Basic costs $18 per month.");
  const official = src(6, "Quillfin Pricing", "https://www.quillfin.com/pricing", "Quillfin Basic costs $18 per month per seat.");
  const v = verdict(claim("Quillfin Basic", "$15 per month"), "$18 per month", 5, null, [blog, official]);
  return v.source?.id === 6 && v.source_official;
});
test("verdict: values carry their origin so memory and web are distinguishable", () => {
  const v = verdict(claim("Quillfin Basic", "$15 per month", "supported"), "$18 per month", 1, null, [quillfinPage]);
  return v.old_value_origin === "earlier conversation" && v.current_value_origin === "web search" && v.old_value_basis.includes("matched its source");
});
test("verdict: unverified earlier values are labelled as such", () =>
  verdict(claim("Quillfin Basic", "$15 per month", "stated"), "$18 per month", 1, null, [quillfinPage]).old_value_basis.includes("not verified"));

test("timing: effective date after the earlier answer is within the period", () => assessTiming(recordedAt, "1 December 2026", tuesday).state === "within_period");
test("timing: effective date before the earlier answer is before the period", () => assessTiming(recordedAt, "1 October 2026", tuesday).state === "before_period");
test("timing: a month-only date overlapping the earlier answer stays unknown", () => assessTiming(recordedAt, "November 2026", tuesday).state === "unknown");
test("timing: a month entirely before the earlier answer is before the period", () => assessTiming(recordedAt, "August 2025", tuesday).state === "before_period" && assessTiming(recordedAt, "October 2026", tuesday).state === "before_period");
test("timing: a month-only date after the earlier answer is within the period", () => assessTiming(recordedAt, "December 2026", tuesday).state === "within_period");
test("timing: a day inside the earlier answer's own date counts as within the period", () => assessTiming(recordedAt, "24 November 2026", tuesday).state === "within_period");
test("verdict: a month-only effective date that overlaps stays DIFFERENCE_DETECTED without claiming outdated", () => {
  const v = verdict(claim("Quillfin Basic", "$15 per month"), "$18 per month", 1, "November 2026", [quillfinPage]);
  return v.status === "DIFFERENCE_DETECTED" && !v.reason.includes("already outdated") && v.reason.includes("unclear");
});
test("timing: notes never invite a 'nothing changed' claim", () => {
  const notes = [assessTiming(recordedAt, "1 October 2026", tuesday).note, assessTiming(recordedAt, null, tuesday).note];
  return notes.every((n) => !/not a change since then/i.test(n)) && notes.every((n) => /do not/i.test(n));
});
test("timing: no effective date stays unknown", () => assessTiming(recordedAt, null, tuesday).state === "unknown");
test("timing: a future effective date is not a change that has happened", () => assessTiming(recordedAt, "1 March 2027", new Date("2026-12-01T09:00:00Z")).state === "unknown");

const zorbexPage = src(1, "Zorbex Pricing Calculator", "https://calc.example/zorbex", "Estimate your Zorbex monthly bill. Zorbex Basic costs $6 per month.");
test("citations: a claim about one entity cannot cite another entity's page", () => {
  const out = audit("Quillfin Basic starts at $6 per month [1].", [zorbexPage]);
  return !out.text.includes("[1]") && out.removed === 1;
});
test("citations: the number must be stated for the claimed entity, not a neighbour", () => {
  const both = src(2, "Hosting prices", "https://compare.example/hosts", "Zorbex costs $6 per month. Quillfin costs $20 per month.");
  return !audit("Quillfin costs $6 per month [2].", [both]).text.includes("[2]");
});
test("citations: the right entity with the right number is kept", () => {
  const both = src(2, "Hosting prices", "https://compare.example/hosts", "Zorbex costs $6 per month. Quillfin costs $20 per month.");
  return audit("Quillfin costs $20 per month [2].", [both]).text.includes("[2]");
});
test("citations: a source quoting the value for a different billing period is rejected", () => {
  const yearly = src(3, "Quillfin Pricing", "https://quillfin.com/pricing", "Quillfin Basic costs $25 per year.");
  return !audit("Quillfin Basic costs $25 per month [3].", [yearly]).text.includes("[3]");
});
test("citations: billing text like 'per month, billed annually' still supports a monthly price", () => {
  const both = src(3, "Quillfin Pricing", "https://quillfin.com/pricing", "Quillfin Basic is $14 per user per month, billed annually.");
  return audit("Quillfin Basic costs $14 per month [3].", [both]).text.includes("[3]");
});
test("citations: a source older than the requested period cannot confirm a recent announcement", () => {
  const old = src(4, "Quillfin news", "https://quillfin.com/news", "Quillfin announced a new plan.", "2026-09-01");
  const out = audit("Quillfin announced a new plan [4].", [old], { sinceDate: new Date("2026-11-24T00:00:00Z") });
  return !out.text.includes("[4]");
});
test("citations: a source inside the requested period confirms it", () => {
  const fresh = src(4, "Quillfin news", "https://quillfin.com/news", "Quillfin announced a new plan.", "2026-11-28");
  return audit("Quillfin announced a new plan [4].", [fresh], { sinceDate: new Date("2026-11-24T00:00:00Z") }).text.includes("[4]");
});
test("citations: a feature claim must be discussed by the source", () => {
  const unrelated = src(5, "Marrow Cloud blog", "https://marrow.example/blog", "Marrow Cloud shares its hiring plans for next year.");
  return !audit("Marrow Cloud shipped automatic failover clustering support [5].", [unrelated]).text.includes("[5]");
});
test("citations: dates written in the answer are not treated as claimed values", () => {
  const page = src(6, "Quillfin Pricing", "https://quillfin.com/pricing", "Quillfin Basic costs $25 per month.");
  return audit("On November 24, 2026 Quillfin Basic cost $25 per month [6].", [page]).text.includes("[6]");
});
test("citations: one bad id in a list is dropped and the good one kept", () => {
  const good = src(7, "Quillfin Pricing", "https://quillfin.com/pricing", "Quillfin Basic costs $25 per month.");
  const out = audit("Quillfin Basic costs $25 per month [1, 7].", [zorbexPage, good]).text;
  return out.includes("[7]") && !out.includes("1,");
});
test("citations: an id that is not a search result is removed with no message", () => {
  const out = audit("Quillfin Basic changed [6].", [zorbexPage]);
  return !out.text.includes("[6]") && !out.text.toLowerCase().includes("could not confirm");
});
test("citations: user-facing text never contains internal validation wording", () => {
  const out = audit("Quillfin Basic starts at $6 per month [1]. Marrow Cloud costs $9 per month [1].", [zorbexPage]);
  return !/no matching source|validation|rejected|audit/i.test(out.text);
});
test("citations: uncertainty is expressed in plain language when every citation is lost", () =>
  audit("Quillfin Basic starts at $6 per month [1].", [zorbexPage]).text.includes("I could not confirm this from the sources I found."));
test("citations: rejection reasons are kept for the developer log", () => {
  const out = audit("Quillfin Basic starts at $6 per month [1].", [zorbexPage]);
  return out.rejections.length === 1 && out.rejections[0].reason.includes("never mentions");
});
test("citations: ids are parsed from lists and singles", () => {
  const ids = citedIds("A [1, 5] and B [7].");
  return ids.has(1) && ids.has(5) && ids.has(7) && ids.size === 3;
});

test("registry: parallel searches never collide or reorder ids", async () => {
  const registry = new Map<string, Src>();
  const make = (n: number, urls: string[]) => async () => {
    await new Promise((r) => setTimeout(r, Math.random() * 20));
    return { hits: urls.map((u) => ({ title: `T ${u}`, url: u, content: `body ${n} ${u}`, publishedDate: null })), retrievedAt: "", cached: false };
  };
  const fakes = [
    make(1, ["https://a.example/1", "https://shared.example/x", "https://a.example/2"]),
    make(2, ["https://shared.example/x", "https://b.example/1"]),
    make(3, ["https://c.example/1", "https://shared.example/x", "https://a.example/1"]),
  ];
  const outs = await Promise.all(fakes.map((f, i) => runSearch(registry, { query: `query ${i} entity${i}` }, f as never)));
  const ids = [...registry.values()].map((s) => s.id).sort((a, b) => a - b);
  const unique = new Set(ids).size === ids.length && ids.every((id, i) => id === i + 1);
  const consistent = outs.every((o) => o.results.every((r) => registry.get(r.url)?.id === r.id));
  const sharedOnce = outs.flatMap((o) => o.results).filter((r) => r.url === "https://shared.example/x").every((r) => r.id === registry.get("https://shared.example/x")!.id);
  return unique && consistent && sharedOnce;
});
test("registry: a source's snippet merges text from every search that returned it", async () => {
  const registry = new Map<string, Src>();
  const one = async () => ({ hits: [{ title: "T", url: "https://q.example/p", content: "first text", publishedDate: null }], retrievedAt: "", cached: false });
  const two = async () => ({ hits: [{ title: "T", url: "https://q.example/p", content: "second text", publishedDate: null }], retrievedAt: "", cached: false });
  await runSearch(registry, { query: "alpha beta" }, one as never);
  await runSearch(registry, { query: "alpha gamma" }, two as never);
  const snippet = registry.get("https://q.example/p")!.snippet;
  return snippet.includes("first text") && snippet.includes("second text");
});
test("official: a subject's own site ranks first in search results", async () => {
  const registry = new Map<string, Src>();
  const fake = async () => ({
    hits: [
      { title: "Review", url: "https://reviewsite.example/zorbex-pricing", content: "x", publishedDate: null },
      { title: "Zorbex Pricing", url: "https://zorbex.io/pricing", content: "y", publishedDate: null },
    ],
    retrievedAt: "",
    cached: false,
  });
  const out = await runSearch(registry, { query: "Zorbex pricing" }, fake as never);
  return out.results[0].url === "https://zorbex.io/pricing" && out.results[0].official && !out.results[1].official;
});
test("official: a page that only mentions the subject in its path is not official", () => officialScore("https://calc.example/pricing-calculator/zorbex", ["zorbex"]) === 0);

test("official page: the excerpt keeps price lines and drops navigation noise", () => {
  const raw = ["Home", "Products", "Docs", "Basic plan", "Starts at $6 per month", "0.1 CPU and 256 MB", "Contact sales", "Careers", "Press"].join("\n");
  const out = pickExcerpt(raw);
  return out.includes("$6 per month") && !out.includes("Careers") && out.length <= 1800;
});
test("official page: only a subject's own pricing page is fetched and its text reaches the model", async () => {
  const registry = new Map<string, Src>();
  const fake = async () => ({
    hits: [
      { title: "Review", url: "https://reviewsite.example/zorbex-pricing", content: "third party", publishedDate: null },
      { title: "Zorbex Pricing", url: "https://zorbex.io/pricing", content: "short snippet", publishedDate: null },
    ],
    retrievedAt: "",
    cached: false,
  });
  const fetched: string[] = [];
  const pageFetch = async (url: string) => { fetched.push(url); return "Zorbex Basic costs $6 per month"; };
  const out = await runSearch(registry, { query: "Zorbex pricing" }, fake as never, undefined, pageFetch);
  const official = out.results.find((r) => r.url === "https://zorbex.io/pricing")!;
  const other = out.results.find((r) => r.url.includes("reviewsite"))!;
  return fetched.length === 1 && fetched[0] === "https://zorbex.io/pricing" && official.snippet.includes("$6 per month") && other.snippet === "third party";
});
test("official page: a failed page fetch falls back to the search snippet", async () => {
  const registry = new Map<string, Src>();
  const fake = async () => ({ hits: [{ title: "Zorbex Pricing", url: "https://zorbex.io/pricing", content: "short snippet", publishedDate: null }], retrievedAt: "", cached: false });
  const out = await runSearch(registry, { query: "Zorbex pricing" }, fake as never, undefined, async () => null);
  return out.results[0].snippet === "short snippet";
});

const concepts: Record<string, number> = { database: 0, hosts: 0, supabase: 0, neon: 0, affordable: 1, cheap: 1, price: 1, docker: 2 };
const fakeEmbed = async (text: string) => {
  const v = new Float32Array(8);
  for (const w of text.toLowerCase().match(/[a-z]+/g) ?? []) if (w in concepts) v[concepts[w]] += 1;
  const n = Math.sqrt(v.reduce((a, b) => a + b * b, 0)) || 1;
  return v.map((x) => x / n);
};
const t1 = db.addTurn("default", "pg-chat", "user", "We shortlisted Supabase and Neon for our database", null, "2026-11-24T04:00:00.000Z");
const t2 = db.addTurn("default", "pg-chat", "assistant", "Supabase Pro is $25 per month. Neon Launch is $19 per month.", null, "2026-11-24T04:01:00.000Z");
db.addClaims("default", Number(t2), "2026-11-24T04:01:00.000Z", [
  { subject: "Supabase Pro", attribute: "price per month", value: "$25", sourceUrl: null, sourcePublished: null, evidence: "stated" },
]);
for (const id of [t1, t2]) {
  const turn = db.getTurn(Number(id))!;
  db.saveEmbedding(turn.id, config.embeddingModel, await fakeEmbed(turn.content));
}
db.addTurn("alice", "alice-chat", "user", "Alice private database question", null, "2026-11-25T04:00:00.000Z");

const pack = (text: string, extra: object = {}) =>
  buildMemoryPack({ userId: "default", conversationId: "now", text, now: tuesday, timezone: tz, embedQuery: fakeEmbed, minSimilarity: 0.5, ...extra });

test("retrieval: date window finds the saved chat", async () => (await pack("Last Tuesday I asked about hosting")).text.includes("Supabase Pro is $25"));
test("retrieval: empty date says nothing was saved", async () => (await pack("What did I ask you on 10 October?")).text.includes("No saved conversations were found"));
test("retrieval: semantic match works with no shared keywords", async () => (await pack("Are those hosts still affordable?")).signals.semantic > 0);
test("retrieval: embedding failure does not throw", async () => {
  const p = await pack("Supabase pricing", { embedQuery: async () => { throw new Error("down"); } });
  return p.signals.semantic === 0 && p.turnCount > 0;
});
test("retrieval: other profiles are never returned", async () => !(await pack("database question")).text.includes("Alice private"));
test("retrieval: token budget is respected", async () => (await pack("Supabase Neon database", { tokenBudget: 80 })).tokens <= 80);
test("retrieval: remembered facts are labelled as stated, not verified", async () => (await pack("Supabase price")).text.includes("stated, not verified"));

test("queue: failed job backs off and dies after repeated failures", () => {
  db.db.prepare("delete from jobs").run();
  db.enqueueJob("embed_turn", { turnId: 1 });
  const job = db.nextJob()!;
  db.failJob(job, "x");
  if (db.nextJob()) return false;
  for (let i = 0; i < 6; i++) {
    db.db.prepare("update jobs set run_after = '2000-01-01', status = 'pending' where id = ? and status != 'failed'").run(job.id);
    const next = db.nextJob();
    if (!next) break;
    db.failJob(next, "x");
  }
  return (db.db.prepare("select status from jobs where id = ?").get(job.id) as { status: string }).status === "failed";
});

for (const name of ["regression", "search", "security", "failures", "recall", "prefetch", "voice", "files", "lang", "speech", "transcribe", "matrix", "hardening", "persistence", "fixes"]) {
  const suite = await import(`./suites/${name}.js`);
  suite.default(test);
}

let failed = 0;
for (const c of cases) {
  let ok = false;
  try {
    ok = await c.run();
  } catch (error) {
    console.log(`     error: ${error instanceof Error ? error.stack : error}`);
  }
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${c.name}`);
}
console.log(`\n${cases.length - failed}/${cases.length} passed`);
fs.rmSync(dir, { recursive: true, force: true });
process.exit(failed ? 1 : 0);
