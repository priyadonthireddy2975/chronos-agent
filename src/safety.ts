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

export function sanitizeQuery(query: string) {
  if (/\b(?:sk|pk|key|token|secret|bearer)[-_ ]?[A-Za-z0-9_-]{16,}/i.test(query)) {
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
