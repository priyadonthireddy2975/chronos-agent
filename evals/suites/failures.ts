import { runSearch } from "../../src/agent/searchTool.js";
import { buildVerdict } from "../../src/agent/verdict.js";
import { unverifiedNotice } from "../../src/metrics.js";
import { buildMemoryPack } from "../../src/memory/retrieve.js";
import { fakeProvider, hit, makeSession, type Register } from "./util.js";

const now = new Date("2026-12-01T09:00:00Z");
const recordedAt = "2026-11-24T04:00:00.000Z";
const claim = (subject: string, value: string) => ({ subject, attribute: "price", value, said_at: recordedAt, evidence: "stated" });
const src = (id: number, title: string, url: string, snippet: string, publishedDate: string | null = null) => ({ id, title, url, publishedDate, snippet });

export default function register(test: Register) {
  test("memory: no embedding request is made when nothing has been stored to compare against", async () => {
    let calls = 0;
    await buildMemoryPack({ userId: "nobody-at-all", conversationId: "x", text: "What is the best CRM?", now, timezone: "Asia/Kolkata", embedQuery: async () => {
      calls++;
      return new Float32Array(8);
    } });
    return calls === 0;
  });
  test("failure: a provider error becomes a clear result, never an exception or an invented answer", async () => {
    const provider = fakeProvider(() => [], 0, () => true);
    const { session } = makeSession(provider);
    const out = await runSearch(new Map(), { query: "zorbex pricing" }, (p) => session.search(p));
    return out.error === "unavailable" && out.results.length === 0 && /do not guess/i.test(out.message ?? "") && session.stats.failed === 1;
  });
  test("failure: when every search fails the answer carries a plain notice that it is unverified", async () => {
    const provider = fakeProvider(() => [], 0, () => true);
    const { session } = makeSession(provider);
    await runSearch(new Map(), { query: "alpha pricing" }, (p) => session.search(p));
    await runSearch(new Map(), { query: "bravo pricing" }, (p) => session.search(p));
    return /could not reach the web search service/i.test(unverifiedNotice(session) ?? "");
  });
  test("failure: a refused search gets an accurate notice, not a claim that the service was unreachable", async () => {
    const { session } = makeSession(fakeProvider(() => []), { SEARCH_MAX_PER_TURN: "0" });
    await runSearch(new Map(), { query: "alpha pricing" }, (p) => session.search(p));
    const notice = unverifiedNotice(session) ?? "";
    return /could not run the web search/i.test(notice) && !/reach/i.test(notice);
  });
  test("failure: no notice when no search was needed, or when at least one search worked", async () => {
    const idle = makeSession(fakeProvider(() => [])).session;
    const provider = fakeProvider((p) => [hit(`https://${p.query.split(" ")[0]}.example/p`, "Zorbex Basic costs $6 per month for each seat.")], 0, (p) => p.query.startsWith("bravo"));
    const { session } = makeSession(provider);
    await runSearch(new Map(), { query: "alpha pricing" }, (p) => session.search(p));
    await runSearch(new Map(), { query: "bravo pricing" }, (p) => session.search(p));
    return unverifiedNotice(idle) === null && unverifiedNotice(session) === null;
  });
  test("failure: a failed search is not cached, so the next attempt retries the provider", async () => {
    const provider = fakeProvider((p) => [hit("https://zorbex.io/p", `${p.query} Zorbex Basic costs $6 per month for each seat.`)], 0, (_p, call) => call === 1);
    const one = makeSession(provider);
    const first = await runSearch(new Map(), { query: "zorbex pricing" }, (p) => one.session.search(p));
    const { session: second } = makeSession(provider, {}, { cache: one.cache });
    const again = await runSearch(new Map(), { query: "zorbex pricing" }, (p) => second.search(p));
    return first.error === "unavailable" && again.error === null && again.results.length === 1;
  });
  test("failure: a provider that is too slow is cut off at the configured timeout", async () => {
    const provider = fakeProvider(() => [], 200);
    const { session } = makeSession(provider, { SEARCH_TIMEOUT_MS: "30" });
    const started = Date.now();
    const out = await runSearch(new Map(), { query: "zorbex pricing" }, (p) => session.search(p));
    return out.error === "unavailable" && Date.now() - started < 150;
  });
  test("failure: a failed official page read falls back to the search snippet without an error", async () => {
    const provider = fakeProvider(() => [hit("https://zorbex.io/pricing", "Zorbex pricing snippet text that is long enough to be kept.", "Zorbex pricing")]);
    const { session } = makeSession(provider, {}, { pageProvider: async () => { throw new Error("extract down"); } });
    const out = await runSearch(new Map(), { query: "zorbex pricing" }, (p) => session.search(p), undefined, (u) => session.page(u));
    return out.error === null && out.results[0].snippet.startsWith("Zorbex pricing snippet");
  });

  test("conflict: when an official page and a third-party page give different values the official one is used", () => {
    const official = src(1, "Zorbex Pricing", "https://zorbex.io/pricing", "Zorbex Basic costs $18 per month.");
    const blog = src(2, "Zorbex review", "https://reviews.example/zorbex", "Zorbex Basic costs $20 per month.");
    const v = buildVerdict({ claim: claim("Zorbex Basic", "$15 per month"), currentValue: "$18 per month", sourceId: 2, effectiveDate: "30 November 2026", sources: [official, blog], now });
    return v.source?.id === 1 && v.source_official === true;
  });
  test("conflict: a source that still lists the earlier value is reported as disagreeing, not ignored", () => {
    const newer = src(1, "Zorbex Pricing", "https://zorbex.io/pricing", "Zorbex Basic costs $18 per month.");
    const legacy = src(2, "Zorbex legacy docs", "https://docs.zorbex.io/legacy", "Zorbex Basic costs $15 per month.");
    const v = buildVerdict({ claim: claim("Zorbex Basic", "$15 per month"), currentValue: "$18 per month", sourceId: 1, effectiveDate: "30 November 2026", sources: [newer, legacy], now });
    return /disagree/i.test(v.reason) || v.status === "DIFFERENCE_DETECTED";
  });
  test("conflict: an earlier answer that was itself unverified is labelled so", () => {
    const page = src(1, "Zorbex Pricing", "https://zorbex.io/pricing", "Zorbex Basic costs $18 per month.");
    const v = buildVerdict({ claim: { ...claim("Zorbex Basic", "$15 per month"), evidence: "stated" }, currentValue: "$18 per month", sourceId: 1, effectiveDate: null, sources: [page], now });
    return /not verified|stated|recorded/i.test(`${v.old_value_basis} ${v.old_value_origin}`);
  });

  test("memory: a profile with no history gets an empty pack, not an invented past", async () => {
    const pack = await buildMemoryPack({ userId: "nobody", conversationId: "x", text: "What did we talk about before?", now, timezone: "Asia/Kolkata", embedQuery: async () => new Float32Array(8) });
    return pack.turnCount === 0 && pack.claimCount === 0;
  });
  test("memory: a question about an empty date says nothing was saved and offers no turns", async () => {
    const pack = await buildMemoryPack({ userId: "default", conversationId: "x", text: "What did I ask you on 10 October?", now, timezone: "Asia/Kolkata", embedQuery: async () => new Float32Array(8) });
    return /No saved conversations were found/.test(pack.text) && pack.turnCount === 0;
  });
  test("memory: an unrelated question does not pull in unrelated history", async () => {
    const pack = await buildMemoryPack({ userId: "default", conversationId: "x", text: "Explain how photosynthesis works", now, timezone: "Asia/Kolkata", embedQuery: async () => new Float32Array(8), minSimilarity: 0.9 });
    return pack.signals.semantic === 0;
  });
}
