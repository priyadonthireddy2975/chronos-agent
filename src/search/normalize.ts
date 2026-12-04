const fillers = new Set(["the", "a", "an", "please", "kindly", "pls", "कृपया", "దయచేసి"]);

const negations = new Set([
  "not", "no", "without", "excluding", "exclude", "except", "never", "none", "non", "cannot",
  "isnt", "arent", "wasnt", "werent", "dont", "doesnt", "didnt", "wont", "cant", "hasnt", "havent", "shouldnt", "wouldnt",
  "नहीं", "बिना", "छोड़कर", "सिवाय", "కాదు", "లేదు", "లేకుండా", "తప్ప",
]);

const directional = new Set([
  "from", "to", "into", "onto", "than", "before", "after", "since", "until", "till", "by", "over", "under",
  "above", "below", "between", "versus", "vs", "then", "against", "through", "within", "during",
  "से", "तक", "पहले", "बाद", "बनाम", "నుండి", "నుంచి", "వరకు", "ముందు", "తర్వాత", "తరువాత", "వర్సెస్",
]);

export type NormalizedQuery = {
  text: string;
  tokens: string[];
  negated: boolean;
  ordered: boolean;
  canonical: string;
};

export function normalizeQuery(query: string): NormalizedQuery {
  const cleaned = query
    .normalize("NFKC")
    .replace(/[\u200B\u200E\u200F\u202A-\u202E\u2060\uFEFF]/g, "")
    .replace(/[’'`]/g, "");

  const raw = cleaned
    .replace(/(\d),(?=\d{3}(?!\d))/g, "$1")
    .replace(/[^\p{L}\p{M}\p{N}\u200C\u200D$€£₹%.\-/:+#@]+/gu, " ")
    .split(/\s+/)
    .map((token) => token.replace(/^[.:,/\-]+|[.:,/\-]+$/g, ""))
    .filter(Boolean);

  const kept = raw.filter((token, index) => !(fillers.has(token) || (index === 0 && fillers.has(token.toLowerCase()))));
  const tokens = kept.map((token) => token.toLowerCase());
  const negated = tokens.some((token) => negations.has(token));
  const ordered = negated || tokens.some((token) => directional.has(token)) || tokens.some((token) => token.includes("/"));
  const text = tokens.join(" ");
  const canonical = ordered ? text : [...tokens].sort().join(" ");
  return { text, tokens, negated, ordered, canonical };
}

export function sameQuery(a: string, b: string) {
  return normalizeQuery(a).canonical === normalizeQuery(b).canonical;
}
