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

export function resolveDates(text: string, now: Date, tz: string): DateWindow[] {
  const today = localToday(now, tz);
  const parts = partsIn(now, tz);
  const ref = new Date(parts.y, parts.m - 1, parts.d, parts.h, parts.mi, 0);
  const lower = text.toLowerCase();
  const windows: DateWindow[] = [];

  const mondayOffset = (weekday(today) + 6) % 7;
  const thisMonday = addDays(today, -mondayOffset);

  const local = relativeTermsIn(lower);
  if (local.has("yesterday")) {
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
    const firstThis = { y: today.y, m: today.m, d: 1 };
    const lastPrev = addDays(firstThis, -1);
    windows.push(windowOf({ y: lastPrev.y, m: lastPrev.m, d: 1 }, lastPrev, tz, "last month"));
  }
  const lastDays = lower.match(/\b(?:last|past)\s+(\d{1,2})\s+days\b/);
  if (lastDays) {
    const n = Number(lastDays[1]);
    windows.push(windowOf(addDays(today, -n), today, tz, `last ${n} days`));
  }

  for (const result of chrono.parse(text, ref, { forwardDate: false })) {
    if (/week|month|\bdays\b/i.test(result.text)) continue;
    if (/^(today|now|tonight|currently|right now)$/i.test(result.text.trim())) continue;
    const date = result.start.date();
    const ymd: Ymd = { y: date.getFullYear(), m: date.getMonth() + 1, d: date.getDate() };
    if (!result.start.isCertain("year") && compare(ymd, today) > 0) ymd.y -= 1;
    if (compare(ymd, today) > 0) continue;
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
