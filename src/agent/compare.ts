import * as chrono from "chrono-node";

export type Outcome = "same" | "different" | "uncomparable" | "insufficient";
export type Kind = "price" | "version" | "date" | "number" | "text";

export type CompareResult = {
  outcome: Outcome;
  kind: Kind;
  reason: string;
  supported: boolean;
};

type Price = { amount: number; currency: string; period: "month" | "year" | null };

const currencySymbols: Record<string, string> = { $: "USD", "€": "EUR", "£": "GBP", "₹": "INR", rs: "INR", "rs.": "INR" };

function toNumber(raw: string) {
  return Number(raw.replace(/,/g, ""));
}

function parsePrice(text: string): Price | null {
  const lower = text.toLowerCase();
  const symbolFirst = lower.match(/(\$|€|£|₹|usd|eur|gbp|inr|rs\.?)\s?(\d[\d,]*(?:\.\d+)?)/);
  const codeLast = lower.match(/(\d[\d,]*(?:\.\d+)?)\s?(usd|eur|gbp|inr)\b/);
  let currency: string | null = null;
  let amount: number | null = null;
  if (symbolFirst) {
    const sym = symbolFirst[1];
    currency = currencySymbols[sym] ?? sym.toUpperCase();
    amount = toNumber(symbolFirst[2]);
  } else if (codeLast) {
    currency = codeLast[2].toUpperCase();
    amount = toNumber(codeLast[1]);
  } else if (/^\s*(free|\$?0)\b/.test(lower) && lower.trim().length <= 24) {
    return { amount: 0, currency: "ANY", period: null };
  }
  if (currency === null || amount === null || Number.isNaN(amount)) return null;
  let period: Price["period"] = null;
  if (/(per|\/|a)\s?(month|mo)\b|monthly/.test(lower)) period = "month";
  else if (/(per|\/|a)\s?(year|yr)\b|annual(ly)?|yearly/.test(lower)) period = "year";
  return { amount, currency, period };
}

function parseVersion(text: string): number[] | null {
  const match = text.match(/\bv?(\d+(?:\.\d+){1,3})\b/);
  return match ? match[1].split(".").map(Number) : null;
}

function parseDate(text: string): string | null {
  const results = chrono.parse(text, new Date(), { forwardDate: false });
  const hit = results.find((r) => r.start.isCertain("month") && r.start.isCertain("year"));
  if (!hit) return null;
  const d = hit.start.date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function parseNumber(text: string): number | null {
  const match = text.trim().match(/^\D{0,3}(\d[\d,]*(?:\.\d+)?)\s?%?$/);
  return match ? toNumber(match[1]) : null;
}

function compareVersions(a: number[], b: number[]) {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

const filler = new Set("the and for with that this per from are was were has have plan tier free paid".split(" "));

function tokens(text: string) {
  return (text.toLowerCase().match(/[a-z0-9][a-z0-9.$€£₹%-]*/g) ?? []).filter((t) => t.length > 1 && !filler.has(t));
}

function numberTokens(text: string) {
  return new Set((text.replace(/,/g, "").match(/\d+(?:\.\d+)?/g) ?? []).map((n) => String(Number(n))));
}

export function supportsValue(value: string, evidence: string): boolean {
  const haystack = evidence.toLowerCase();
  const valueNumbers = [...numberTokens(value)];
  if (valueNumbers.length) {
    const have = numberTokens(evidence);
    return valueNumbers.every((n) => have.has(n));
  }
  const wanted = tokens(value);
  if (!wanted.length) return false;
  const hits = wanted.filter((t) => haystack.includes(t)).length;
  return hits / wanted.length >= 0.6;
}

function pct(from: number, to: number) {
  if (from === 0) return "";
  const change = ((to - from) / from) * 100;
  return ` (${change > 0 ? "+" : ""}${change.toFixed(0)}%)`;
}

export function compareValues(oldValue: string, newValue: string | null, evidence: string | null): CompareResult {
  if (!newValue || !newValue.trim()) {
    return { outcome: "insufficient", kind: "text", reason: "No current value was found, so nothing can be confirmed.", supported: false };
  }
  if (!evidence || !evidence.trim()) {
    return { outcome: "insufficient", kind: "text", reason: "No current source was cited for the new value.", supported: false };
  }
  if (!supportsValue(newValue, evidence)) {
    return {
      outcome: "insufficient",
      kind: "text",
      reason: "The new value does not appear in the text of the cited source, so it is not accepted as evidence.",
      supported: false,
    };
  }

  const oldPrice = parsePrice(oldValue);
  const newPrice = parsePrice(newValue);
  if (oldPrice && newPrice) {
    const kind: Kind = "price";
    const sameCurrency = oldPrice.currency === newPrice.currency || oldPrice.currency === "ANY" || newPrice.currency === "ANY";
    if (!sameCurrency) {
      return { outcome: "uncomparable", kind, reason: `Currencies differ (${oldPrice.currency} vs ${newPrice.currency}), so a direct comparison is not safe.`, supported: true };
    }
    if (oldPrice.period && newPrice.period && oldPrice.period !== newPrice.period) {
      return { outcome: "uncomparable", kind, reason: `Billing periods differ (${oldPrice.period} vs ${newPrice.period}), so the prices are not comparable as stated.`, supported: true };
    }
    if (oldPrice.amount === newPrice.amount) {
      return { outcome: "same", kind, reason: "Same price as when it was stated and in the current source. This does not show whether it changed in between.", supported: true };
    }
    return { outcome: "different", kind, reason: `Price moved from ${oldPrice.amount} to ${newPrice.amount}${pct(oldPrice.amount, newPrice.amount)}.`, supported: true };
  }

  const oldVersion = parseVersion(oldValue);
  const newVersion = parseVersion(newValue);
  if (oldVersion && newVersion) {
    const diff = compareVersions(newVersion, oldVersion);
    if (diff === 0) {
      return { outcome: "same", kind: "version", reason: "Same version as when it was stated.", supported: true };
    }
    return { outcome: "different", kind: "version", reason: `Version moved from ${oldVersion.join(".")} to ${newVersion.join(".")} (${diff > 0 ? "newer" : "older"}).`, supported: true };
  }

  const oldDate = parseDate(oldValue);
  const newDate = parseDate(newValue);
  if (oldDate && newDate) {
    if (oldDate === newDate) {
      return { outcome: "same", kind: "date", reason: "Same date as when it was stated.", supported: true };
    }
    return { outcome: "different", kind: "date", reason: `Date moved from ${oldDate} to ${newDate}.`, supported: true };
  }

  const oldNumber = parseNumber(oldValue);
  const newNumber = parseNumber(newValue);
  if (oldNumber !== null && newNumber !== null) {
    if (oldNumber === newNumber) {
      return { outcome: "same", kind: "number", reason: "Same figure as when it was stated.", supported: true };
    }
    return { outcome: "different", kind: "number", reason: `Figure moved from ${oldNumber} to ${newNumber}${pct(oldNumber, newNumber)}.`, supported: true };
  }

  const a = tokens(oldValue).join(" ");
  const b = tokens(newValue).join(" ");
  if (a && a === b) {
    return { outcome: "same", kind: "text", reason: "Same wording as when it was stated.", supported: true };
  }
  return {
    outcome: "different",
    kind: "text",
    reason: "The wording differs and cannot be compared mechanically. Check the source text before saying the facts differ.",
    supported: true,
  };
}
