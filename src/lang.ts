export const languageNames: Record<string, string> = {
  en: "English",
  hi: "Hindi",
  te: "Telugu",
};

export const languageSetting = /^(auto|[a-z]{2})$/;

export function selectedLanguage(code: string | undefined) {
  return code && languageNames[code] ? { code, name: languageNames[code] } : null;
}

export type Relative = "yesterday" | "thisWeek" | "lastWeek" | "lastMonth";

const relativeTerms: Record<Relative, string[]> = {
  yesterday: ["बीते कल", "నిన్న"],
  thisWeek: ["इस हफ्ते", "इस हफ़्ते", "इस सप्ताह", "ఈ వారం"],
  lastWeek: ["पिछले हफ्ते", "पिछले हफ़्ते", "पिछले सप्ताह", "बीते सप्ताह", "గత వారం", "క్రితం వారం"],
  lastMonth: ["पिछले महीने", "पिछले माह", "గత నెల", "క్రితం నెల"],
};

const memoryTerms = [
  "पिछली बार", "मैंने क्या", "क्या पूछा", "क्या कहा", "याद है", "చివరిసారి", "నేను ఏమి", "ఏమి అడిగాను", "ఏమి చెప్పాను", "గుర్తు", "છેલ્લી વખત", "મેં શું", "શું પૂછ્યું", "યાદ છે",
];

const lastTimeTerms = ["पिछली बार", "చివరిసారి"];

const changeTerms = [
  "बदल", "ताज़ा", "ताजा", "अभी", "वर्तमान", "आज", "अपडेट", "अब भी", "మార", "ఇప్పుడు", "తాజా", "ప్రస్తుత", "ఇంకా", "ఈరోజు", "నేడు", "બદલા", "હવે", "તાજેતરના", "હાલ", "આજે",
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
