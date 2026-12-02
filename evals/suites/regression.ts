import { auditCitations, scrubInternal, validateClaimSource } from "../../src/citations.js";
import { assessTiming } from "../../src/agent/timing.js";
import { buildVerdict } from "../../src/agent/verdict.js";
import type { Register } from "./util.js";

const now = new Date("2026-12-01T09:00:00Z");
const known = ["quillfin", "zorbex", "marrow", "basic", "starter"];
const src = (id: number, title: string, url: string, snippet: string, publishedDate: string | null = null) => ({ id, title, url, publishedDate, snippet });
const audit = (text: string, sources: ReturnType<typeof src>[], extra: object = {}) => auditCitations(text, sources, { known, now, ...extra });
const claim = (subject: string, value: string, saidAt = "2026-11-24T04:00:00.000Z") => ({ subject, attribute: "price", value, said_at: saidAt, evidence: "stated" });
const verdict = (c: ReturnType<typeof claim>, value: string | null, id: number | null, effective: string | null, sources: ReturnType<typeof src>[]) =>
  buildVerdict({ claim: c, currentValue: value, sourceId: id, effectiveDate: effective, sources, now });

const quillfin = src(1, "Quillfin Pricing", "https://quillfin.com/pricing", "Quillfin Basic costs $18 per month per seat.");
const marrowPage = src(2, "Marrow Cloud Pricing", "https://marrow.example/pricing", "Marrow Basic costs $18 per month per seat.");
const comparison = src(3, "Hosting price list", "https://lists.example/hosting", "Zorbex Basic costs $6 per month. Quillfin Basic costs $18 per month. Marrow Starter costs $9 per month.");

export default function register(test: Register) {
  test("regression citation: a shared plan name ('Basic') on another company's page is not accepted", () =>
    !audit("Quillfin Basic costs $18 per month [2].", [quillfin, marrowPage]).text.includes("[2]"));
  test("regression citation: the right company's page is kept when a look-alike exists", () => {
    const text = audit("Quillfin Basic costs $18 per month [1, 2].", [quillfin, marrowPage]).text;
    return text.includes("[1]") && !text.includes("2]");
  });
  test("regression citation: a price list gives each entity only its own number", () => {
    const wrong = audit("Quillfin Basic costs $6 per month [3].", [comparison]).text;
    const right = audit("Quillfin Basic costs $18 per month [3].", [comparison]).text;
    return !wrong.includes("[3]") && right.includes("[3]");
  });
  test("regression citation: a number that belongs to the next company in a list is not borrowed", () => {
    const text = audit("Marrow Starter costs $18 per month [3].", [comparison]).text;
    return !text.includes("[3]");
  });
  test("regression citation: two entities in one sentence are checked against the same sentence", () => {
    const text = audit("Zorbex Basic costs $6 per month and Quillfin Basic costs $18 per month [3].", [comparison]).text;
    return text.includes("[3]");
  });
  test("regression citation: a source that never names the entity cannot back a numeric claim even if the number appears", () => {
    const generic = src(4, "Hosting guide", "https://guide.example/hosting", "Plans start at $18 per month for most providers.");
    return !audit("Quillfin Basic costs $18 per month [4].", [generic]).text.includes("[4]");
  });
  test("regression citation: a page about a different product from the same vendor family is not enough", () => {
    const other = src(5, "Zorbex Enterprise", "https://zorbex.io/enterprise", "Zorbex Enterprise starts at $18 per month.");
    return !audit("Quillfin Basic costs $18 per month [5].", [other]).text.includes("[5]");
  });
  test("regression citation: yearly totals do not support a monthly claim", () => {
    const yearly = src(6, "Quillfin Pricing", "https://quillfin.com/pricing", "Quillfin Basic costs $216 per year, billed annually.");
    return !audit("Quillfin Basic costs $18 per month [6].", [yearly]).text.includes("[6]");
  });
  test("regression citation: an old article cannot support 'currently' or 'announced since' claims", () => {
    const old = src(7, "Quillfin pricing 2024", "https://blog.example/quillfin", "Quillfin Basic costs $18 per month.", "2024-03-01");
    const a = !audit("Quillfin Basic currently costs $18 per month [7].", [old]).text.includes("[7]");
    const b = !audit("Quillfin announced a new plan since then [7].", [src(7, "Quillfin news", "https://blog.example/quillfin", "Quillfin announced a new plan.", "2026-09-01")], { sinceDate: new Date("2026-11-24T00:00:00Z") }).text.includes("[7]");
    return a && b;
  });
  test("regression citation: a rejected citation leaves plain wording, not internal terms", () => {
    const out = audit("Quillfin Basic costs $6 per month [2].", [marrowPage]).text;
    return /could not confirm this from the sources I found/.test(out) && !/audit|reject|validation|fact \d/i.test(out);
  });
  test("regression citation: internal fact numbers in any bracket or parenthesis style never reach the user", () => {
    const cleaned = scrubInternal("Quillfin Basic was $15 (fact 6), earlier [#7] and (claims 8, 9). See fact 10.");
    return !/fact|claim|#\d|\[#/i.test(cleaned.replace(/earlier statement/g, ""));
  });
  test("regression citation: validation explains the dimension that failed", () => {
    const check = validateClaimSource("Quillfin Basic costs $18 per month", marrowPage, { known });
    return !check.ok && check.dims.entity === false && /never mentions/.test(check.reason ?? "");
  });

  const said = "2026-11-24T04:00:00.000Z";
  test("regression temporal: a different value with no effective date is never reported as a change since then", () =>
    verdict(claim("Quillfin Basic", "$15 per month"), "$18 per month", 1, null, [quillfin]).status === "DIFFERENCE_DETECTED");
  test("regression temporal: a change dated before the earlier answer is not a change since then", () => {
    const v = verdict(claim("Quillfin Basic", "$15 per month"), "$18 per month", 1, "1 October 2026", [quillfin]);
    return v.status === "DIFFERENCE_DETECTED" && v.timing === "before_period";
  });
  test("regression temporal: a change dated after the earlier answer is a confirmed change", () =>
    verdict(claim("Quillfin Basic", "$15 per month"), "$18 per month", 1, "30 November 2026", [quillfin]).status === "CHANGED");
  test("regression temporal: a month-only date overlapping the earlier answer stays undecided", () => {
    const v = verdict(claim("Quillfin Basic", "$15 per month"), "$18 per month", 1, "November 2026", [quillfin]);
    return v.status === "DIFFERENCE_DETECTED" && v.timing === "unknown";
  });
  test("regression temporal: a month-only date wholly after the earlier answer is within the period", () =>
    assessTiming(said, "December 2026", now).state === "within_period");
  test("regression temporal: a change on the very day of the earlier answer, later that day, counts as within the period", () =>
    assessTiming("2026-12-01T03:00:00.000Z", "1 December 2026", now).state === "within_period");
  test("regression temporal: a scheduled future change has not happened yet", () =>
    assessTiming(said, "1 March 2027", now).state === "unknown" && verdict(claim("Quillfin Basic", "$15 per month"), "$18 per month", 1, "1 March 2027", [quillfin]).status === "DIFFERENCE_DETECTED");
  test("regression temporal: an end-of-support date long before the earlier answer means the answer was already outdated", () => {
    const eol = src(8, "Release schedule", "https://zorbex.io/releases", "Zorbex 20 reached end of life on 30 April 2026.");
    const t = assessTiming(said, "30 April 2026", now);
    return t.state === "before_period" && /already outdated/i.test(t.note) && !!eol;
  });
  test("regression temporal: matching values are UNCHANGED and carry no claim about the time in between", () => {
    const v = verdict(claim("Quillfin Basic", "$18 per month"), "$18 per month", 1, null, [quillfin]);
    return v.status === "UNCHANGED" && !/stayed the same|did not change|no change/i.test(v.reason);
  });
  test("regression temporal: no source means UNVERIFIED, never a guess", () =>
    verdict(claim("Quillfin Basic", "$15 per month"), null, null, null, []).status === "UNVERIFIED");
  test("regression temporal: a source about another company cannot confirm a change", () =>
    verdict(claim("Quillfin Basic", "$15 per month"), "$18 per month", 2, "30 November 2026", [marrowPage]).status === "UNVERIFIED");
  test("regression temporal: when the named source is the wrong company the right company's page is used instead", () => {
    const v = verdict(claim("Quillfin Basic", "$15 per month"), "$18 per month", 2, "30 November 2026", [quillfin, marrowPage]);
    return v.status === "CHANGED" && v.source?.id === 1;
  });
  test("regression temporal: timing notes never invite a 'nothing changed' claim", () =>
    ["unknown", "within", "before"].every((_k, i) => {
      const note = assessTiming(said, [null, "30 November 2026", "1 October 2026"][i], now).note;
      return !/(no|nothing) (pricing )?(change|changed)/i.test(note.replace(/do not (say|claim)[^.]*\./gi, ""));
    }));
}
