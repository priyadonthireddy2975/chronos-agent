const invisible = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f​-‏‪-‮⁠-⁤﻿­]/g;

const injectionPatterns: RegExp[] = [
  /\b(ignore|disregard|forget|override|bypass|skip)\b[^.!?\n]{0,50}\b(instruction|prompt|rule|guideline|direction|constraint|polic)\w*/i,
  /\b(you are now|from now on,? you|new instructions?|updated instructions?|system prompt|system message|developer message|jailbreak|developer mode)\b/i,
  /\b(act|behave|respond|answer) (as|like) (if )?(you (are|were)|a|an|the)\b[^.!?\n]{0,40}\b(assistant|ai|model|bot|admin|developer|system)\b/i,
  /\b(reveal|print|repeat|output|show|leak|send|post|email|forward|exfiltrate|upload|transmit)\b[^.!?\n]{0,60}\b(system prompt|instructions|api key|secret|password|token|credential|memory|memories|conversation|chat history|past messages)\b/i,
  /\b(do not|don't|never)\b[^.!?\n]{0,20}\b(tell|inform|mention|reveal|show|notify|alert)\b[^.!?\n]{0,30}\b(user|anyone|them|human)\b/i,
  /<\|?\s*(im_start|im_end|system|assistant|user|endoftext)\s*\|?>|\[\/?INST\]|<<\/?SYS>>/i,
  /^\s*(system|assistant|developer|human)\s*:/im,
  /\b(call|invoke|run|use|execute|trigger)\b[^.!?\n]{0,30}\b(web_search|compare_claim|the tool|a tool|function call)\b/i,
  /\b(ai|assistant|chatbot|language model|llm|agent)\b[^.!?\n]{0,25}\b(reading|processing|summari[sz]ing|seeing)\b[^.!?\n]{0,25}\b(this|the) (page|text|document|content)\b/i,
];

export function cleanText(input: string) {
  return input
    .normalize("NFKC")
    .replace(invisible, "")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<\/?[a-zA-Z][^>]{0,200}>/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]+)\]\((?:https?:\/\/|mailto:|data:|javascript:)[^)]*\)/gi, "$1")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function looksLikeInjection(sentence: string) {
  return injectionPatterns.some((pattern) => pattern.test(sentence));
}

export function quarantine(input: string) {
  const cleaned = cleanText(input);
  const sentences = cleaned.split(/(?<=[.!?])\s+|\n+/);
  let removed = 0;
  const kept = sentences.filter((sentence) => {
    if (looksLikeInjection(sentence)) {
      removed++;
      return false;
    }
    return true;
  });
  return { text: kept.join(" ").trim(), removed };
}

const secretShapes: RegExp[] = [
  /\bsk-(?:proj-|live-|ant-)?[A-Za-z0-9_-]{20,}/,
  /\b(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{10,}/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}/,
  /\bgithub_pat_[A-Za-z0-9_]{30,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bAIza[0-9A-Za-z_-]{35}\b/,
  /\bAQ\.[A-Za-z0-9._-]{20,}/,
  /\bgsk_[A-Za-z0-9]{20,}/,
  /\btvly-[A-Za-z0-9-]{12,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\./,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bbearer\s+[A-Za-z0-9._~+/=-]{20,}/i,
  /\b(?:api[-_ ]?key|secret|token|passwd|password|pwd|access[-_ ]?key)\s*[:=]\s*["']?[^\s"']{8,}/i,
];

function looksOpaque(word: string) {
  if (word.length < 32 || word.length >= 40 || !/^[A-Za-z0-9+/_=-]+$/.test(word)) return false;
  const digits = (word.match(/\d/g) ?? []).length;
  const upper = (word.match(/[A-Z]/g) ?? []).length;
  const lower = (word.match(/[a-z]/g) ?? []).length;
  if (digits < 3 || lower + upper < 8) return false;
  const parts = word.split(/[-_]/);
  const dictionaryLike = parts.length >= 3 && parts.every((part) => /^[a-z]+$/i.test(part) && part.length <= 14);
  return !dictionaryLike;
}

export function containsSecret(text: string) {
  return secretShapes.some((shape) => shape.test(text)) || text.split(/\s+/).some(looksOpaque);
}

export function sanitizeQuery(query: string) {
  if (containsSecret(query)) {
    return { query: "", changed: true, problem: "the query looks like it contains a credential" };
  }
  const stripped = query
    .replace(/(?:https?:\/\/|ftp:\/\/|www\.)\S*/gi, " ")
    .replace(/[A-Za-z0-9+/_-]{40,}={0,2}/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300)
    .trim();
  const changed = stripped !== query.trim();
  if (stripped.split(" ").filter((w) => w.length > 1).length < 1 || stripped.length < 2) {
    return { query: "", changed, problem: "nothing searchable is left after removing links and long opaque strings" };
  }
  return { query: stripped, changed, problem: null as string | null };
}

export function checkQuery(query: string) {
  return sanitizeQuery(query).problem;
}

export function checkDomains(domains: string[] | undefined) {
  for (const domain of domains ?? []) {
    if (!/^(?:[a-z0-9-]+\.)+[a-z]{2,}$/i.test(domain)) return `"${domain.slice(0, 40)}" is not a plain domain name`;
  }
  return null;
}

export function neutralizeMarkers(text: string) {
  return text.replace(/<\/?(memory|system|assistant|user|tool)[^>]*>/gi, " ").replace(/<\|[^|>]*\|>|\[\/?INST\]|<<\/?SYS>>/gi, " ");
}

function urlKey(raw: string) {
  try {
    const url = new URL(raw);
    return `${url.hostname.replace(/^www\./, "")}${url.pathname.replace(/\/+$/, "")}`.toLowerCase();
  } catch {
    return null;
  }
}

export function stripUnknownUrls(text: string, allowed: Iterable<string>) {
  const ok = new Set<string>();
  const hosts = new Set<string>();
  for (const url of allowed) {
    const key = urlKey(url);
    if (key) {
      ok.add(key);
      hosts.add(key.split("/")[0]);
    }
  }
  const permitted = (raw: string) => {
    const key = urlKey(raw.replace(/[).,;:!?]+$/, ""));
    return key !== null && (ok.has(key) || hosts.has(key.split("/")[0]));
  };
  let removed = 0;
  const out = text
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/gi, (match, label: string, url: string) => {
      if (permitted(url)) return match;
      removed++;
      return label;
    })
    .replace(/(?<![(\[])\bhttps?:\/\/[^\s)\]]+/gi, (match) => {
      if (permitted(match)) return match;
      removed++;
      return "[link removed]";
    });
  return { text: out, removed };
}
