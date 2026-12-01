export const generic = new Set(
  [
    "the", "this", "that", "these", "those", "yes", "no", "here", "now", "there", "remains", "still", "also", "however",
    "pricing", "price", "prices", "plan", "plans", "pro", "starter", "sales", "hub", "essential", "standard", "growth",
    "team", "crm", "free", "launch", "changed", "unchanged", "unverified", "difference", "detected", "per", "month",
    "year", "seat", "user", "since", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
    "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november",
    "december", "you", "your", "our", "its", "for", "and", "with", "from", "not", "but", "new", "old", "one", "all",
    "any", "after", "before", "postgres", "postgresql", "database", "databases", "hosting", "host", "hosts", "managed",
    "cloud", "usage", "based", "server", "serverless", "compute", "storage", "memory", "instance", "cost", "costs",
    "billing", "monthly", "annual", "annually", "billed", "starts", "starting", "smallest", "paid", "tier", "tiers",
    "official", "docs", "documentation", "release", "releases", "version", "versions", "latest", "current", "recorded",
    "earlier", "answer", "conversation", "memory", "search", "source", "sources", "web", "today", "last", "per",
  ],
);

export function capitalEntities(text: string) {
  const found = text.match(/\b[A-Z][A-Za-z0-9]{2,}(?:\.[A-Za-z]+)?\b/g) ?? [];
  return [...new Set(found.map((w) => w.toLowerCase()).filter((w) => !generic.has(w)))];
}

export function subjectTokens(text: string) {
  const found = text.toLowerCase().match(/[a-z0-9][a-z0-9-]{2,}/g) ?? [];
  return [...new Set(found.filter((w) => !generic.has(w) && !/^\d+$/.test(w)))];
}

const monthNames = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";

export function numbersOf(text: string) {
  const cleaned = text
    .replace(new RegExp(`\\b(?:${monthNames})\\.?\\s+\\d{1,2}(?:,?\\s+\\d{4})?`, "gi"), " ")
    .replace(new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?\\s+(?:${monthNames})\\.?(?:,?\\s+\\d{4})?`, "gi"), " ")
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ")
    .replace(/\b(?:19|20)\d{2}\b/g, " ")
    .replace(/\(fact \d+\)/gi, " ");
  const out = new Set<string>();
  for (const match of cleaned.matchAll(/([$€£₹])?\s?(\d[\d,]*(?:\.\d+)?)/g)) {
    const value = match[2].replace(/,/g, "");
    if (match[1] || value.includes(".") || Number(value) >= 10) out.add(value);
  }
  return [...out];
}

export function occurrences(haystack: string, needle: string) {
  const out: number[] = [];
  let from = 0;
  while (true) {
    const idx = haystack.indexOf(needle, from);
    if (idx === -1) break;
    const before = haystack[idx - 1] ?? "";
    const after = haystack[idx + needle.length] ?? "";
    const afterNext = haystack[idx + needle.length + 1] ?? "";
    const startsOk = !/[\d.]/.test(before) || (before === "." && !/\d/.test(haystack[idx - 2] ?? ""));
    const endsOk = !/\d/.test(after) && !(after === "." && /\d/.test(afterNext));
    if (startsOk && endsOk) out.push(idx);
    from = idx + 1;
  }
  return out;
}

const periodPatterns: Array<[string, RegExp]> = [
  ["month", /\b(?:per|a|each|every)\s+month\b|\/\s?mo(?:nth)?\b|\bmonthly\b/],
  ["year", /\b(?:per|a|each|every)\s+year\b|\/\s?(?:yr|year)\b|\bannual(?:ly)?\b|\byearly\b/],
  ["hour", /\b(?:per|an|each)\s+hour\b|\/\s?hr\b|-hour\b|\bhourly\b/],
  ["day", /\b(?:per|a|each)\s+day\b|\/\s?day\b|\bdaily\b/],
];

export function periodsOf(text: string) {
  const lower = text.toLowerCase();
  return new Set(periodPatterns.filter(([, re]) => re.test(lower)).map(([name]) => name));
}

export function periodsCompatible(a: Set<string>, b: Set<string>) {
  if (!a.size || !b.size) return true;
  return [...a].some((p) => b.has(p));
}

export function orderedKnown(text: string, known: string[]) {
  const set = new Set(known);
  const seen: string[] = [];
  for (const word of text.toLowerCase().match(/[a-z0-9][a-z0-9-]{2,}/g) ?? []) {
    if (set.has(word) && !seen.includes(word)) seen.push(word);
  }
  return seen;
}

export function clause(haystack: string, idx: number, length: number, before: number, after: number) {
  let start = Math.max(0, idx - before);
  let end = Math.min(haystack.length, idx + length + after);
  const left = haystack.slice(start, idx);
  const breakLeft = Math.max(left.lastIndexOf(". "), left.lastIndexOf("\n"), left.lastIndexOf("; "), left.lastIndexOf("! "), left.lastIndexOf("? "));
  if (breakLeft !== -1) start += breakLeft + 1;
  const right = haystack.slice(idx + length, end);
  const candidates = [right.indexOf(". "), right.indexOf("\n"), right.indexOf("; ")].filter((n) => n !== -1);
  if (candidates.length) end = idx + length + Math.min(...candidates);
  return haystack.slice(start, end);
}
