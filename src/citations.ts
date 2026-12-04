import { capitalEntities, clause, dominantScript, generic, indicWords, normalizeDigits, numbersOf, occurrences, orderedKnown, periodsCompatible, periodsOf, stemOf } from "./text.js";

export function citedIds(text: string) {
  const ids = new Set<number>();
  for (const match of text.matchAll(/\[(\d+(?:\s*,\s*\d+)*)\]/g)) {
    for (const part of match[1].split(",")) ids.add(Number(part.trim()));
  }
  return ids;
}

export type AuditSource = { id: number; title: string; url: string; snippet: string; publishedDate?: string | null };

export type Check = {
  ok: boolean;
  reason: string | null;
  dims: { entity: boolean; value: boolean; billing: boolean; temporal: boolean; predicate: boolean };
};

type Options = { entities?: string[]; known?: string[]; sinceDate?: Date | null; now?: Date };

const recencyCue =
  /\b(since|recently|newly|just (?:announced|launched|released|changed)|this week|this month|last week|announced|launched|released|introduced)\b|हाल ही में|हाल में|घोषणा|जारी किया|ఇటీవల|ప్రకటించ|విడుదల/i;
const currentCue = /\b(now|currently|today|current)\b|अभी|वर्तमान|आज|ప్రస్తుతం|ఇప్పుడు|ఈరోజు/i;
const staleDays = 540;

export function validateClaimSource(rawSegment: string, source: AuditSource, options: Options = {}): Check {
  const now = options.now ?? new Date();
  const segment = normalizeDigits(rawSegment);
  const haystack = normalizeDigits(`${source.title} ${source.url} ${source.snippet}`).toLowerCase().replace(/(\d),(?=\d)/g, "$1");
  const head = `${source.title} ${source.url}`.toLowerCase();
  const entities = options.entities ?? (options.known ? orderedKnown(segment, options.known) : capitalEntities(segment));
  const dims = { entity: true, value: true, billing: true, temporal: true, predicate: true };
  let reason: string | null = null;
  const fail = (key: keyof typeof dims, why: string) => {
    dims[key] = false;
    reason ??= why;
  };

  if (entities.length) {
    const matched = entities.filter((e) => haystack.includes(e)).length;
    if (!haystack.includes(entities[0]) || matched < Math.ceil(entities.length / 2)) {
      fail("entity", `the source never mentions ${entities[0]}`);
    }
  }

  const lead = entities[0];
  const pageAbout = lead !== undefined && head.includes(lead);
  const numbers = numbersOf(segment);
  if (numbers.length && dims.entity) {
    const wanted = periodsOf(segment);
    let found = false;
    let bound = false;
    let billing = false;
    for (const n of numbers) {
      for (const idx of occurrences(haystack, n)) {
        found = true;
        const entityContext = clause(haystack, idx, n.length, 70, 15);
        const near = entities.length === 0 || pageAbout || entityContext.includes(lead);
        if (!near) continue;
        bound = true;
        if (periodsCompatible(wanted, periodsOf(clause(haystack, idx, n.length, 40, 45)))) billing = true;
      }
    }
    if (!found) fail("value", "the value does not appear in the source");
    else if (!bound) fail("value", "the value appears in the source but not for this entity");
    else if (!billing) fail("billing", "the source states the value for a different billing period");
  }

  const published = source.publishedDate ? Date.parse(source.publishedDate) : NaN;
  if (!Number.isNaN(published)) {
    if (options.sinceDate && recencyCue.test(segment) && published < options.sinceDate.getTime()) {
      fail("temporal", "the source predates the requested period");
    }
    if (currentCue.test(segment) && now.getTime() - published > staleDays * 86_400_000) {
      fail("temporal", "the source is too old to confirm a current value");
    }
  }

  if (!numbers.length) {
    const entitySet = new Set([...entities, ...capitalEntities(segment)]);
    const predicates = [...new Set((segment.toLowerCase().match(/[a-z][a-z-]{4,}/g) ?? []).filter((w) => !generic.has(w) && !entitySet.has(w)))];
    if (predicates.length >= 2 && !predicates.some((w) => haystack.includes(w))) {
      fail("predicate", "the source does not discuss what is claimed");
    }
    const words = indicWords(segment);
    if (words.length >= 3 && indicWords(haystack).length >= 3 && !words.some((w) => haystack.includes(stemOf(w)))) {
      fail("predicate", "the source does not discuss what is claimed");
    }
  }

  return { ok: Object.values(dims).every(Boolean), reason, dims };
}

export type Rejection = { id: number; reason: string; segment: string };

const unconfirmed = {
  latin: "I could not confirm this from the sources I found.",
  devanagari: "मैं इसे अपने मिले स्रोतों से पुष्टि नहीं कर पाया।",
  telugu: "ఈ సమాచారాన్ని నేను కనుగొన్న మూలాల నుండి నిర్ధారించలేకపోయాను.",
};

export function auditCitations(text: string, sources: AuditSource[], context: { sinceDate?: Date | null; now?: Date; known?: string[] } = {}) {
  const byId = new Map(sources.map((s) => [s.id, s]));
  const rejections: Rejection[] = [];
  const lines = text.split("\n").map((line) => {
    const segments = line.split(/(?<=[.!?।॥])\s+(?=[A-Z*\d"“(]|\p{Script=Devanagari}|\p{Script=Telugu})/u);
    return segments
      .map((segment) => {
        const plain = segment.replace(/\[\d+(?:\s*,\s*\d+)*\]/g, " ");
        let lostKnown = false;
        let kept = 0;
        const rewritten = segment.replace(/\s*\[(\d+(?:\s*,\s*\d+)*)\]/g, (_match, ids: string) => {
          const all = ids.split(",").map((x) => Number(x.trim()));
          const good: number[] = [];
          for (const id of all) {
            const source = byId.get(id);
            if (!source) {
              rejections.push({ id, reason: "not a search result from this turn", segment: plain.trim() });
              continue;
            }
            const check = validateClaimSource(plain, source, context);
            if (check.ok) good.push(id);
            else {
              lostKnown = true;
              rejections.push({ id, reason: check.reason ?? "unsupported", segment: plain.trim() });
            }
          }
          kept += good.length;
          return good.length ? ` [${good.join(", ")}]` : "";
        });
        if (lostKnown && kept === 0 && !/could not confirm|నిర్ధారించలేకపోయాను|पुष्टि नहीं कर पाया/i.test(rewritten)) {
          return `${rewritten.replace(/\s+$/, "")} ${unconfirmed[dominantScript(plain)]}`;
        }
        return rewritten;
      })
      .join(" ");
  });
  return { text: lines.join("\n"), removed: rejections.length, rejections };
}

export function scrubInternal(text: string) {
  return text
    .replace(/\s*\[#\d+(?:\s*,\s*#?\d+)*\]/g, "")
    .replace(/\s*\((?:fact|claim)s?\s+#?\d+(?:\s*(?:,|and)\s*#?\d+)*\)/gi, "")
    .replace(/\b(?:fact|claim)\s+#?\d+\b/gi, "that earlier statement");
}
