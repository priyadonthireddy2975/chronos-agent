const fillers = new Set(["the", "a", "an", "please", "kindly", "pls"]);

const negations = new Set([
  "not", "no", "without", "excluding", "exclude", "except", "never", "none", "non", "cannot",
  "isnt", "arent", "wasnt", "werent", "dont", "doesnt", "didnt", "wont", "cant", "hasnt", "havent", "shouldnt", "wouldnt",
]);

const directional = new Set([
  "from", "to", "into", "onto", "than", "before", "after", "since", "until", "till", "by", "over", "under",
  "above", "below", "between", "versus", "vs", "then", "against", "through", "within", "during",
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
    .replace(/[​-‏‪-‮⁠﻿]/g, "")
    .replace(/[’'`]/g, "");

  const raw = cleaned
    .replace(/[^\p{L}\p{N}$€£₹%.\-/:+#@]+/gu, " ")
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
