import * as chrono from "chrono-node";
import { localizedLastTimeCue, localizedMemoryCue, relativeTermsIn } from "./lang.js";

export type DateWindow = { label: string; from: string; to: string };

type Ymd = { y: number; m: number; d: number };

const pad = (n: number) => String(n).padStart(2, "0");

export function safeTimezone(tz: string | undefined): string {
  if (!tz) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
}

function partsIn(date: Date, tz: string) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const out: Record<string, number> = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== "literal") out[part.type] = Number(part.value);
  }
  return { y: out.year, m: out.month, d: out.day, h: out.hour, mi: out.minute, s: out.second };
}

function offsetMs(date: Date, tz: string) {
  const p = partsIn(date, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s) - Math.floor(date.getTime() / 1000) * 1000;
}

function startOfLocalDay({ y, m, d }: Ymd, tz: string) {
  const guess = Date.UTC(y, m - 1, d);
  const first = guess - offsetMs(new Date(guess), tz);
  return guess - offsetMs(new Date(first), tz);
}

function addDays({ y, m, d }: Ymd, n: number): Ymd {
  const date = new Date(Date.UTC(y, m - 1, d + n));
  return { y: date.getUTCFullYear(), m: date.getUTCMonth() + 1, d: date.getUTCDate() };
}

function weekday({ y, m, d }: Ymd) {
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

function compare(a: Ymd, b: Ymd) {
  return a.y - b.y || a.m - b.m || a.d - b.d;
}

function label({ y, m, d }: Ymd) {
  return `${y}-${pad(m)}-${pad(d)}`;
}

function windowOf(start: Ymd, end: Ymd, tz: string, text?: string): DateWindow {
  const from = new Date(startOfLocalDay(start, tz)).toISOString();
  const to = new Date(startOfLocalDay(addDays(end, 1), tz) - 1).toISOString();
  const name = compare(start, end) === 0 ? label(start) : `${label(start)} to ${label(end)}`;
  return { label: text ? `${text.replace(/^(on|at|in)\s+/i, "")} (${name})` : name, from, to };
}

export function localToday(now: Date, tz: string): Ymd {
  const p = partsIn(now, tz);
  return { y: p.y, m: p.m, d: p.d };
}

export function formatLocal(iso: string, tz: string) {
  const date = new Date(iso);
  const p = partsIn(date, tz);
  const day = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short" }).format(date);
  return `${p.y}-${pad(p.m)}-${pad(p.d)} ${day} ${pad(p.h)}:${pad(p.mi)}`;
}

const numberWords: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
const countOf = (raw: string) => (/^\d+$/.test(raw) ? Number(raw) : (numberWords[raw] ?? 0));
const countPattern = "(\\d{1,3}|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)";

const ambiguousWords = new Set(["sat", "sun", "mon", "tue", "tues", "wed", "thu", "thur", "thurs", "fri", "may", "march", "august", "mar", "jan", "feb", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec", "second", "minute", "hour", "noon"]);
const dateIntroducers = new Set(["in", "on", "since", "during", "last", "this", "next", "of", "from", "until", "till", "by", "before", "after", "every", "each", "through", "to", "and"]);

function lastWordBefore(text: string, index: number) {
  return /([\p{L}]+)\s*$/u.exec(text.slice(0, index))?.[1]?.toLowerCase() ?? "";
}

function isAmbiguousWord(text: string, result: { text: string; index: number }) {
  const word = result.text.trim().toLowerCase().replace(/\.$/, "");
  if (!ambiguousWords.has(word) || /\s/.test(result.text.trim())) return false;
  return !dateIntroducers.has(lastWordBefore(text, result.index));
}

function monthEnd(y: number, m: number): Ymd {
  return addDays({ y: m === 12 ? y + 1 : y, m: m === 12 ? 1 : m + 1, d: 1 }, -1);
}

function shiftMonths({ y, m, d }: Ymd, n: number): Ymd {
  const total = y * 12 + (m - 1) - n;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  return { y: ny, m: nm, d: Math.min(d, monthEnd(ny, nm).d) };
}

export function resolveDates(text: string, now: Date, tz: string): DateWindow[] {
  const today = localToday(now, tz);
  const parts = partsIn(now, tz);
  const ref = new Date(parts.y, parts.m - 1, parts.d, parts.h, parts.mi, 0);
  const lower = text.toLowerCase();
  const windows: DateWindow[] = [];
  const dayFirst = !/^(America|US)\//.test(tz);
  const parser = dayFirst ? chrono.en.GB : chrono.en;
  const clampToToday = (ymd: Ymd) => (compare(ymd, today) > 0 ? today : ymd);

  const mondayOffset = (weekday(today) + 6) % 7;
  const thisMonday = addDays(today, -mondayOffset);

  const local = relativeTermsIn(lower);
  if (local.has("yesterday") || /\byesterday\b/.test(lower)) {
    const day = addDays(today, -1);
    windows.push(windowOf(day, day, tz, "yesterday"));
  }
  if (/\blast week\b/.test(lower) || local.has("lastWeek")) {
    const start = addDays(thisMonday, -7);
    windows.push(windowOf(start, addDays(start, 6), tz, "last week"));
  }
  if (/\bthis week\b/.test(lower) || local.has("thisWeek")) {
    windows.push(windowOf(thisMonday, today, tz, "this week"));
  }
  if (/\blast month\b/.test(lower) || local.has("lastMonth")) {
    const lastPrev = addDays({ y: today.y, m: today.m, d: 1 }, -1);
    windows.push(windowOf({ y: lastPrev.y, m: lastPrev.m, d: 1 }, lastPrev, tz, "last month"));
  }
  if (/\bthis month\b/.test(lower) || local.has("thisMonth")) {
    windows.push(windowOf({ y: today.y, m: today.m, d: 1 }, today, tz, "this month"));
  }
  if (/\blast year\b/.test(lower) || local.has("lastYear")) {
    windows.push(windowOf({ y: today.y - 1, m: 1, d: 1 }, { y: today.y - 1, m: 12, d: 31 }, tz, "last year"));
  }
  if (/\bthis year\b/.test(lower) || local.has("thisYear")) {
    windows.push(windowOf({ y: today.y, m: 1, d: 1 }, today, tz, "this year"));
  }
  const lastSpan = new RegExp(`\\b(?:last|past)\\s+${countPattern}\\s+(days?|weeks?|months?)\\b`).exec(lower);
  if (lastSpan) {
    const n = countOf(lastSpan[1]);
    const unit = lastSpan[2].replace(/s$/, "");
    if (n > 0) {
      const start = unit === "day" ? addDays(today, -n) : unit === "week" ? addDays(today, -7 * n) : shiftMonths(today, n);
      windows.push(windowOf(start, today, tz, `last ${n} ${unit}${n === 1 ? "" : "s"}`));
    }
  }
  const ago = new RegExp(`\\b${countPattern}\\s+(days?|weeks?|months?)\\s+ago\\b`).exec(lower);
  if (ago) {
    const n = countOf(ago[1]);
    const unit = ago[2].replace(/s$/, "");
    if (n > 0) {
      if (unit === "day") {
        const day = addDays(today, -n);
        windows.push(windowOf(day, day, tz, `${n} day${n === 1 ? "" : "s"} ago`));
      } else if (unit === "week") {
        const start = addDays(thisMonday, -7 * n);
        windows.push(windowOf(start, addDays(start, 6), tz, `${n} week${n === 1 ? "" : "s"} ago`));
      } else {
        const when = shiftMonths(today, n);
        windows.push(windowOf({ y: when.y, m: when.m, d: 1 }, monthEnd(when.y, when.m), tz, `${n} month${n === 1 ? "" : "s"} ago`));
      }
    }
  }

  let rest = text;
  const blank = (from: number, to: number) => {
    rest = rest.slice(0, from) + " ".repeat(to - from) + rest.slice(to);
  };

  const rangePattern = /\b(?:between|from)\s+(.{1,40}?)\s+(?:and|to|until|till|through)\s+(.{1,40}?)(?=[?.,;!]|\s+(?:in|on|about|what|did|which|how)\b|$)/gi;
  for (const match of text.matchAll(rangePattern)) {
    let a = match[1].trim();
    const b = match[2].trim();
    if (/^\d{1,2}(?:st|nd|rd|th)?$/i.test(a)) a = `${a}${b.replace(/^\d{1,2}(?:st|nd|rd|th)?/i, "")}`;
    const from = parser.parseDate(a, ref, { forwardDate: false });
    const to = parser.parseDate(b, ref, { forwardDate: false });
    if (!from || !to) continue;
    let start: Ymd = { y: from.getFullYear(), m: from.getMonth() + 1, d: from.getDate() };
    let end: Ymd = { y: to.getFullYear(), m: to.getMonth() + 1, d: to.getDate() };
    if (compare(start, end) > 0) [start, end] = [end, start];
    if (compare(end, today) > 0 && compare(start, today) <= 0) end = today;
    if (compare(start, today) > 0) {
      start = { ...start, y: start.y - 1 };
      end = { ...end, y: end.y - 1 };
    }
    if (compare(start, end) > 0) continue;
    windows.push(windowOf(start, clampToToday(end), tz, match[0]));
    blank(match.index ?? 0, (match.index ?? 0) + match[0].length);
  }

  for (const match of rest.matchAll(/\bQ([1-4])\s*(?:of\s+)?((?:19|20)\d{2})\b/gi)) {
    const q = Number(match[1]);
    const y = Number(match[2]);
    const start = { y, m: (q - 1) * 3 + 1, d: 1 };
    if (compare(start, today) <= 0) windows.push(windowOf(start, clampToToday(monthEnd(y, q * 3)), tz, `Q${q} ${y}`));
    blank(match.index ?? 0, (match.index ?? 0) + match[0].length);
  }

  for (const match of rest.matchAll(/\b(?:in|during|throughout|of|for)\s+((?:19|20)\d{2})\b(?!\s*[-./:]\s*\d)(?!\.\d)/gi)) {
    const y = Number(match[1]);
    if (y <= today.y && y >= 1970) windows.push(windowOf({ y, m: 1, d: 1 }, clampToToday({ y, m: 12, d: 31 }), tz, String(y)));
    blank(match.index ?? 0, (match.index ?? 0) + match[0].length);
  }

  for (const result of parser.parse(rest, ref, { forwardDate: false })) {
    if (/\b(?:weeks?|months?|days?|years?|ago)\b/i.test(result.text)) continue;
    if (/^(today|now|tonight|currently|right now)$/i.test(result.text.trim())) continue;
    if (isAmbiguousWord(rest, result)) continue;
    const start = result.start;
    const date = start.date();
    let ymd: Ymd = { y: date.getFullYear(), m: date.getMonth() + 1, d: date.getDate() };
    const dayKnown = start.isCertain("day");
    const monthKnown = start.isCertain("month");

    if (monthKnown && !dayKnown) {
      let y = start.isCertain("year") ? ymd.y : ymd.y;
      if (!start.isCertain("year") && compare({ y, m: ymd.m, d: 1 }, today) > 0) y -= 1;
      const first = { y, m: ymd.m, d: 1 };
      if (compare(first, today) > 0) continue;
      windows.push(windowOf(first, clampToToday(monthEnd(y, ymd.m)), tz, result.text));
      continue;
    }

    if (start.isCertain("weekday") && !monthKnown) {
      while (compare(ymd, today) > 0) ymd = addDays(ymd, -7);
    } else if (!start.isCertain("year") && compare(ymd, today) > 0) {
      ymd = { ...ymd, y: ymd.y - 1 };
    }
    if (compare(ymd, today) > 0) continue;

    if (result.end) {
      const endDate = result.end.date();
      let endYmd: Ymd = { y: endDate.getFullYear(), m: endDate.getMonth() + 1, d: endDate.getDate() };
      if (!start.isCertain("year") && compare(endYmd, today) > 0 && compare(endYmd, ymd) >= 0 && ymd.y !== date.getFullYear()) endYmd = { ...endYmd, y: endYmd.y - 1 };
      if (compare(endYmd, ymd) > 0 && compare(endYmd, addDays(ymd, 366)) <= 0) {
        windows.push(windowOf(ymd, clampToToday(endYmd), tz, result.text));
        continue;
      }
    }
    windows.push(windowOf(ymd, ymd, tz, result.text));
  }

  const seen = new Set<string>();
  return windows.filter((w) => {
    const key = `${w.from}|${w.to}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const englishMemoryCue =
  /\b(did (i|we)|what (did|was|were)|you (told|said|answered|recommended|mentioned|suggested)|i (asked|said|told|mentioned)|we (discussed|talked|shortlisted|chose|looked|picked)|last time|earlier|previous(ly)?|remember|since|still correct|changed)\b/i;

const englishLastTime = /\b(last time|last conversation|previous conversation|previous chat|our last|earlier chat)\b/i;

export const memoryCue = { test: (text: string) => englishMemoryCue.test(text) || localizedMemoryCue(text) };

export const lastTimeCue = { test: (text: string) => englishLastTime.test(text) || localizedLastTimeCue(text) };
