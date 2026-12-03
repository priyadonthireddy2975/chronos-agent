export const LANGUAGES = [
  { code: "en", locale: "en-IN", name: "English", native: "English" },
  { code: "hi", locale: "hi-IN", name: "Hindi", native: "हिन्दी" },
  { code: "te", locale: "te-IN", name: "Telugu", native: "తెలుగు" },
];

export const AUTO = "auto";

const byCode = new Map(LANGUAGES.map((l) => [l.code, l]));

export function languageByCode(code) {
  return byCode.get(code) || null;
}

export function normalizeSetting(value) {
  return value === AUTO || byCode.has(value) ? value : AUTO;
}

export function micLocale(setting, navigatorLanguage = "en-US") {
  const chosen = byCode.get(setting);
  if (!chosen) return navigatorLanguage || "en-US";
  return chosen.locale;
}

const scripts = [
  ["te", /[ఀ-౿]/g],
  ["ta", /[஀-௿]/g],
  ["gu", /[઀-૿]/g],
  ["kn", /[ಀ-೿]/g],
  ["ml", /[ഀ-ൿ]/g],
  ["bn", /[ঀ-৿]/g],
  ["devanagari", /[ऀ-ॿ]/g],
  ["latin", /[A-Za-zÀ-ɏ]/g],
  ["other", /[؀-ۿЀ-ӿͰ-Ͽ֐-׿฀-๿぀-ヿ一-鿿가-힯਀-੿଀-୿]/g],
];

const marathiMarks = ["आहे", "आणि", "नाही", "मी ", "तुम्ही", "काय", "आहेत", "होते", "ला ", "साठी"];
const hindiMarks = ["है", "और", "में", "का ", "की ", "के ", "नहीं", "हैं", "क्या", "को "];

const stopwords = {
  es: ["el", "la", "los", "las", "de", "que", "y", "en", "un", "una", "es", "por", "con", "para", "qué", "cuánto", "cuesta", "cuál", "mi", "me", "te", "se", "lo", "al", "del", "está", "hay", "como", "cómo", "pero", "más", "dónde"],
  fr: ["le", "la", "les", "des", "du", "de", "et", "est", "un", "une", "que", "qui", "dans", "pour", "pas", "sur", "avec", "quel", "quelle", "combien", "coûte", "je", "tu", "il", "vous", "nous", "ce", "ça", "mais", "où", "comment", "au", "aux"],
  de: ["der", "die", "das", "und", "ist", "ein", "eine", "nicht", "ich", "du", "sie", "wie", "was", "kostet", "wieviel", "für", "mit", "von", "zu", "den", "dem", "auf", "im", "es", "auch", "aber", "wo", "wann", "bitte"],
  en: ["the", "is", "are", "what", "how", "much", "does", "do", "and", "of", "to", "in", "for", "with", "me", "my", "you", "it", "this", "that", "can", "will", "was", "were", "price", "cost", "per", "month"],
};

const latinWords = (text) => String(text).toLowerCase().match(/[a-zà-ÿ'’]+/g) || [];

export function scriptCounts(text) {
  const counts = {};
  const value = String(text ?? "");
  for (const [name, re] of scripts) {
    const hits = value.match(re);
    if (hits) counts[name] = hits.length;
  }
  return counts;
}

function latinLanguage(text, hint) {
  const words = latinWords(text);
  const score = { en: 0, es: 0, fr: 0, de: 0 };
  for (const [code, list] of Object.entries(stopwords)) {
    const set = new Set(list);
    for (const w of words) if (set.has(w)) score[code]++;
  }
  if (/[ñ¿¡]/i.test(text)) score.es += 2;
  if (/[ßäöü]/i.test(text)) score.de += 2;
  if (/[àâçèêëîïôûœ]/i.test(text)) score.fr += 1;
  const ranked = Object.entries(score).sort((a, b) => b[1] - a[1]);
  const [best, top] = ranked[0];
  const second = ranked[1][1];
  if (top === 0) return hint && ["es", "fr", "de", "en"].includes(hint) ? hint : "en";
  if (best !== "en" && top === second && hint === best) return best;
  return best;
}

function wordScript(word) {
  const counts = scriptCounts(word);
  const entries = Object.entries(counts);
  return entries.length ? entries.sort((a, b) => b[1] - a[1])[0][0] : null;
}

export function detectLanguage(text, hint = null) {
  const words = String(text ?? "").split(/\s+/).map(wordScript).filter(Boolean);
  if (!words.length) return { code: null, certain: false };
  const tally = {};
  for (const w of words) tally[w] = (tally[w] || 0) + 1;
  const indic = Object.entries(tally).filter(([name]) => !["latin", "other"].includes(name));
  const indicTotal = indic.reduce((sum, [, n]) => sum + n, 0);
  const share = indicTotal / words.length;
  if (indicTotal && share >= 0.3) {
    const [top] = indic.sort((a, b) => b[1] - a[1])[0];
    if (top !== "devanagari") return { code: top, certain: true };
    const value = String(text);
    const mr = marathiMarks.filter((m) => value.includes(m)).length;
    const hi = hindiMarks.filter((m) => value.includes(m)).length;
    if (mr > hi) return { code: "mr", certain: true };
    if (hi > mr) return { code: "hi", certain: true };
    return { code: hint === "mr" ? "mr" : "hi", certain: false };
  }
  if ((tally.other || 0) > (tally.latin || 0)) return { code: "und", certain: true };
  if (!tally.latin) return { code: "und", certain: true };
  return { code: latinLanguage(text, hint), certain: true };
}

export function speechLocale(code, navigatorLanguage = "en-US") {
  const known = byCode.get(code);
  if (!known) return null;
  const nav = String(navigatorLanguage || "").replace("_", "-");
  if (nav.toLowerCase().startsWith(`${code}-`) && code !== "en") return nav;
  return known.locale;
}

export function describeMissing(codes) {
  const names = [...new Set(codes)].map((c) => byCode.get(c)?.name).filter(Boolean);
  if (!names.length) return "Part of this reply is in a language this app cannot read aloud, so it was skipped.";
  return `No ${names.join(" or ")} voice is installed in this browser, so that part was not read aloud rather than mispronounced. Add a voice in your system's speech settings.`;
}

export function micLanguageLabel(setting, navigatorLanguage = "en-US") {
  const locale = micLocale(setting, navigatorLanguage);
  const known = byCode.get(String(locale).toLowerCase().split("-")[0]);
  const name = known ? known.native : locale;
  return setting === AUTO ? `${name} (browser language)` : name;
}
