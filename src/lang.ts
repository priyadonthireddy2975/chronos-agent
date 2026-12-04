export const languageNames: Record<string, string> = {
  en: "English",
  hi: "Hindi",
  te: "Telugu",
};

import { dominantScript } from "./text.js";

export const languageSetting = /^(auto|[a-z]{2})$/;

export function selectedLanguage(code: string | undefined) {
  return code && languageNames[code] ? { code, name: languageNames[code] } : null;
}

export type Relative = "yesterday" | "thisWeek" | "lastWeek" | "lastMonth" | "thisMonth" | "lastYear" | "thisYear";

const relativeTerms: Record<Relative, string[]> = {
  yesterday: ["बीते कल", "నిన్న"],
  thisWeek: ["इस हफ्ते", "इस हफ़्ते", "इस सप्ताह", "ఈ వారం"],
  lastWeek: ["पिछले हफ्ते", "पिछले हफ़्ते", "पिछले सप्ताह", "बीते सप्ताह", "గత వారం", "క్రితం వారం"],
  lastMonth: ["पिछले महीने", "पिछले माह", "గత నెల", "క్రితం నెల"],
  thisMonth: ["इस महीने", "इस माह", "ఈ నెల"],
  lastYear: ["पिछले साल", "पिछले वर्ष", "बीते साल", "గత సంవత్సరం", "గత ఏడాది", "క్రితం సంవత్సరం"],
  thisYear: ["इस साल", "इस वर्ष", "ఈ సంవత్సరం", "ఈ ఏడాది"],
};

const memoryTerms = [
  "पिछली बार", "मैंने क्या", "क्या पूछा", "क्या कहा", "याद है", "చివరిసారి", "నేను ఏమి", "ఏమి అడిగాను", "ఏమి చెప్పాను", "గుర్తు", "છેલ્લી વખત", "મેં શું", "શું પૂછ્યું", "યાદ છે",
];

const lastTimeTerms = ["पिछली बार", "చివరిసారి"];

const changeTerms = [
  "बदल", "अपडेट", "अब भी", "మార", "ఇంకా",
];

const has = (text: string, terms: string[]) => {
  const lower = text.toLowerCase();
  return terms.some((term) => lower.includes(term));
};

export function relativeTermsIn(text: string) {
  const lower = text.toLowerCase();
  const found = new Set<Relative>();
  for (const [kind, terms] of Object.entries(relativeTerms) as Array<[Relative, string[]]>) {
    if (terms.some((term) => lower.includes(term))) found.add(kind);
  }
  return found;
}

export const localizedMemoryCue = (text: string) => has(text, memoryTerms);
export const localizedLastTimeCue = (text: string) => has(text, lastTimeTerms);
export const localizedChangeCue = (text: string) => has(text, changeTerms);

export function inputLanguageHint(message: string, documents: string) {
  const own = message.replace(/\[\d+\]/g, "");
  const letters = (own.match(/\p{L}/gu) ?? []).length;
  const basis = letters >= 12 ? own : `${own} ${documents.slice(0, 4000)}`;
  if (!/\p{L}/u.test(basis)) return "";
  const script = dominantScript(basis);
  if (script === "devanagari") return "The user's latest message and attached documents are mainly in Hindi (Devanagari). Reply in Hindi unless the user asks for another language, even if earlier replies in this conversation were in a different language.";
  if (script === "telugu") return "The user's latest message and attached documents are mainly in Telugu. Reply in Telugu unless the user asks for another language, even if earlier replies in this conversation were in a different language.";
  return "The user's latest message and attached documents are written in Latin letters. Reply in English, unless the message itself is clearly another language written in Roman letters or the user asks for a different language. Do not continue the language of earlier replies just because the conversation used it before.";
}
