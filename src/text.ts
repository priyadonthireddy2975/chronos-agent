export const generic = new Set(
  [
    "the", "this", "that", "these", "those", "yes", "no", "here", "now", "there", "remains", "still", "also", "however",
    "pricing", "price", "prices",
    "free", "changed", "unchanged", "unverified", "difference", "detected", "per", "month",
    "year", "user", "since", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
    "january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november",
    "december", "you", "your", "our", "its", "for", "and", "with", "from", "not", "but", "new", "old", "one", "all",
    "any", "after", "before", 
    "usage", "based", "cost", "costs",
    "billing", "monthly", "annual", "annually", "billed", "starts", "starting", "paid", 
    "official", "docs", "documentation", "release", "releases", "version", "versions", "latest", "current", "recorded",
    "earlier", "answer", "conversation", "memory", "search", "source", "sources", "web", "today", "last", "per",
  ],
);

const digitMaps: Array<[number, number]> = [
  [0x0966, 0x096f],
  [0x0c66, 0x0c6f],
];

export function normalizeDigits(text: string) {
  return text.replace(/[\u0966-\u096f\u0c66-\u0c6f]/g, (ch) => {
    const code = ch.charCodeAt(0);
    const [base] = digitMaps.find(([from, to]) => code >= from && code <= to) as [number, number];
    return String(code - base);
  });
}

export type ScriptName = "latin" | "devanagari" | "telugu";

export function dominantScript(text: string): ScriptName {
  const counts = {
    latin: (text.match(/[A-Za-z]/g) ?? []).length,
    devanagari: (text.match(/\p{Script=Devanagari}/gu) ?? []).length,
    telugu: (text.match(/\p{Script=Telugu}/gu) ?? []).length,
  };
  return (Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0] as ScriptName) ?? "latin";
}

const indicStop = new Set([
  "है", "हैं", "था", "थी", "थे", "और", "का", "की", "के", "में", "से", "पर", "को", "यह", "वह", "एक", "लिए", "तक", "भी", "नहीं", "कि", "जो", "अब", "होता", "होती", "गया", "गई", "करें", "किया", "इस", "उस", "जब", "तो", "या", "लेकिन", "साथ", "बाद", "पहले",
  "ఉంది", "ఉన్నాయి", "ఉన్నది", "మరియు", "కూడా", "అని", "ఇది", "అది", "ఇప్పుడు", "లేదు", "ఉంటుంది", "ఒక", "కానీ", "తో", "లో", "కు", "నుండి", "వరకు", "అయితే", "చేసి", "చేసిన", "కాదు", "ఈ", "ఆ", "మీరు", "నేను", "అలా", "ఇలా", "ఉన్న",
]);

export function indicWords(text: string) {
  const found = text.match(/(?:\p{Script=Devanagari}|\p{Script=Telugu})[\p{L}\p{M}]*/gu) ?? [];
  return [...new Set(found.filter((word) => word.length >= 3 && !indicStop.has(word)))];
}

export function stemOf(word: string) {
  return word.slice(0, Math.max(3, Math.ceil(word.length * 0.7)));
}

const sentenceStart = /(?:^|[.!?।॥:]\s+|\n\s*(?:[-*•]\s+|\d+[.)]\s+)?)[*_("'“‘]*$/;

export function capitalEntities(text: string) {
  const midSentence = new Set<string>();
  const candidates: Array<{ word: string; start: boolean }> = [];
  for (const match of text.matchAll(/\b[A-Z][A-Za-z0-9]{2,}(?:\.[A-Za-z]+)?\b/g)) {
    const idx = match.index ?? 0;
    const start = sentenceStart.test(text.slice(Math.max(0, idx - 12), idx)) || idx === 0;
    candidates.push({ word: match[0], start });
    if (!start) midSentence.add(match[0].toLowerCase());
  }
  const kept = candidates
    .filter(({ word, start }) => {
      const lower = word.toLowerCase();
      if (generic.has(lower)) return false;
      return true;
    })
    .map(({ word }) => word.toLowerCase());
  return [...new Set(kept)];
}

export function subjectTokens(text: string) {
  const found = text.toLowerCase().match(/[a-z0-9][a-z0-9-]{2,}/g) ?? [];
  return [...new Set(found.filter((w) => !generic.has(w) && !/^\d+$/.test(w)))];
}

const monthNames = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";

export function numbersOf(rawText: string) {
  const cleaned = normalizeDigits(rawText)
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
  ["month", /\b(?:per|a|each|every)\s+month\b|\/\s?mo(?:nth)?\b|\bmonthly\b|प्रति\s?माह|प्रतिमाह|हर\s?महीने|मासिक|महीने|నెలకు|ప్రతి\s?నెల|నెలవారీ/],
  ["year", /\b(?:per|a|each|every)\s+year\b|\/\s?(?:yr|year)\b|\bannual(?:ly)?\b|\byearly\b|प्रति\s?वर्ष|प्रति\s?साल|सालाना|वार्षिक|సంవత్సరానికి|ఏడాదికి|ప్రతి\s?సంవత్సరం|వార్షిక/],
  ["hour", /\b(?:per|an|each)\s+hour\b|\/\s?hr\b|-hour\b|\bhourly\b|प्रति\s?घंटा|గంటకు/],
  ["day", /\b(?:per|a|each)\s+day\b|\/\s?day\b|\bdaily\b|प्रति\s?दिन|रोज़ाना|రోజుకు/],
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
