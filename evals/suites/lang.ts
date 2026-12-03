import { systemPrompt, thinkingFor } from "../../src/agent.js";
import { addTurn, ftsQuery, searchTurns } from "../../src/memory/db.js";
import { buildMemoryPack } from "../../src/memory/retrieve.js";
import { changeCue } from "../../src/search/prefetch.js";
import { lastTimeCue, memoryCue, resolveDates } from "../../src/time.js";
import { createDictation } from "../../public/js/dictation.js";
import { detectLanguage, micLanguageLabel, micLocale, speechLocale } from "../../public/js/languages.js";
import { chunkForSpeech } from "../../public/js/speakable.js";
import { createSpeaker } from "../../public/js/speaker.js";
import type { Register } from "./util.js";

const code = (text: string, hint: string | null = null) => (detectLanguage as any)(text, hint).code;
const now = new Date("2026-12-03T09:00:00Z");
const zone = "Asia/Kolkata";
const embedQuery = async () => new Float32Array(8);

class Utter {
  voice: any = null;
  lang = "";
  rate = 1;
  onend: (() => void) | null = null;
  onerror: ((e: any) => void) | null = null;
  constructor(public text: string) {}
}

function speakerWith(voices: Array<{ name: string; lang: string }>, navigatorLanguage = "en-IN") {
  const spoken: Utter[] = [];
  const synth = {
    speak(u: Utter) {
      spoken.push(u);
      setTimeout(() => u.onend?.(), 0);
    },
    cancel() {},
    pause() {},
    resume() {},
    getVoices: () => voices,
  };
  const speaker = (createSpeaker as any)({ speechSynthesis: synth, SpeechSynthesisUtterance: Utter, navigator: { language: navigatorLanguage } });
  return { speaker, spoken };
}

const finish = (speaker: any, text: string, hint: string | null = null) =>
  new Promise<string[]>((resolve) => {
    const events: string[] = [];
    speaker.play("t", text, (state: string, detail?: string) => {
      events.push(detail ? `${state}:${detail}` : state);
      if (state === "idle") resolve(events);
    }, hint);
  });

const voices = [
  { name: "Rishi", lang: "en-IN" },
  { name: "Lekha", lang: "hi-IN" },
  { name: "Geeta", lang: "te-IN" },
  { name: "Samantha", lang: "en-US" },
];

addTurn("lang-user", "lang-old", "user", "నియాన్ ధర ఎంత?", null, "2026-12-02T05:00:00.000Z");
addTurn("lang-user", "lang-old", "assistant", "నియాన్ లాంచ్ ప్లాన్ నెలకు $19.", null, "2026-12-02T05:00:05.000Z");
addTurn("lang-user", "lang-old", "user", "Neon की कीमत क्या है और Render से कैसे अलग है?", null, "2026-12-02T05:05:00.000Z");

export default function register(test: Register) {
  test("language: the four supported languages are recognised, and other scripts and languages are still told apart so they are never read in a wrong voice", () => {
    return (
      code("What does Neon cost per month?") === "en" &&
      code("నియాన్ ధర ఎంత?") === "te" &&
      code("नियॉन की कीमत क्या है?") === "hi" &&
      code("નિયોનની કિંમત શું છે?") === "gu" &&
      code("நியான் விலை என்ன?") === "ta" &&
      code("ನಿಯಾನ್ ಬೆಲೆ ಎಷ್ಟು?") === "kn" &&
      code("നിയോണിന്റെ വില എത്ര?") === "ml" &&
      code("নিয়নের দাম কত?") === "bn" &&
      code("¿Cuánto cuesta Neon por mes y qué incluye?") === "es" &&
      code("Combien coûte Neon par mois et qu'est-ce qui est inclus ?") === "fr" &&
      code("Wie viel kostet Neon im Monat und was ist enthalten?") === "de"
    );
  });
  test("language: Marathi and Hindi share a script and are separated by common words, with the chosen language as tie-break", () => {
    return code("नियॉन ची किंमत काय आहे आणि ते कसे चालते?") === "mr" && code("नियॉन की कीमत क्या है और यह कैसे काम करता है?") === "hi" && code("नियॉन", "mr") === "mr" && code("नियॉन") === "hi";
  });
  test("language: mixed Telugu-English and Hindi-English follow the main script; Roman-letter Hindi cannot be told from English", () => {
    return code("Neon plan ధర ఎంత, Render కంటే cheaper ఆ?") === "te" && code("Neon का pricing page पर latest price क्या है?") === "hi" && code("Neon ka price kitna hai aaj kal?") === "en";
  });
  test("language: scripts the app has no voice or model hint for are reported as unknown, and symbols alone give no language", () => {
    return code("مرحبا كيف حالك") === "und" && code("12345 $19 ...") === null;
  });
  test("language: the microphone follows the chosen language, or the browser's language on Auto", () => {
    return micLocale("te", "en-US") === "te-IN" && micLocale("auto", "en-GB") === "en-GB" && micLocale("hi", "en-US") === "hi-IN" && micLocale("zz", "fr-FR") === "fr-FR";
  });
  test("language: the microphone says which language it is listening in, and that Auto means the browser's", () => {
    return micLanguageLabel("auto", "en-US") === "English (browser language)" && micLanguageLabel("te", "en-US") === "తెలుగు" && micLanguageLabel("hi", "en-US") === "हिन्दी" && micLanguageLabel("auto", "fr-FR") === "fr-FR (browser language)";
  });
  test("language: speech locales are regional, for example te-IN and hi-IN, and unknown languages get none", () => {
    return speechLocale("te") === "te-IN" && speechLocale("hi") === "hi-IN" && speechLocale("en") === "en-IN" && speechLocale("gu") === null && speechLocale("ta") === null && speechLocale("es") === null && speechLocale("und") === null;
  });
  test("language: dictation opens the recogniser in the chosen locale and picks up a change on the next start", () => {
    class Rec {
      static last: Rec;
      lang = "";
      onstart: any;
      constructor() {
        Rec.last = this;
      }
      start() {
        this.onstart?.();
      }
      stop() {}
      abort() {}
    }
    let locale = "te-IN";
    const d = (createDictation as any)({ win: { SpeechRecognition: Rec, isSecureContext: true, navigator: { language: "en-US" } }, getLang: () => locale });
    d.start();
    const first = Rec.last.lang;
    d.abort();
    locale = "hi-IN";
    d.start();
    return first === "te-IN" && Rec.last.lang === "hi-IN";
  });
  test("speech output: a Telugu reply is read with the Telugu voice, and Hindi with the Hindi voice", async () => {
    const a = speakerWith(voices);
    await finish(a.speaker, "నియాన్ లాంచ్ ప్లాన్ నెలకు పంతొమ్మిది డాలర్లు.");
    const b = speakerWith(voices);
    await finish(b.speaker, "नियॉन की कीमत हर महीने उन्नीस डॉलर है।");
    return a.spoken.length === 1 && a.spoken[0].voice.name === "Geeta" && a.spoken[0].lang === "te-IN" && b.spoken.length === 1 && b.spoken[0].voice.name === "Lekha";
  });
  test("speech output: each sentence of a mixed reply gets its own language's voice", async () => {
    const { speaker, spoken } = speakerWith(voices);
    await finish(speaker, "నియాన్ లాంచ్ ప్లాన్ నెలకు ఇరవై డాలర్లు. Render starts at seven dollars per month.");
    return spoken.length === 2 && spoken[0].voice.name === "Geeta" && /^en/.test(spoken[1].lang) && spoken[1].voice.name !== "Geeta";
  });
  test("speech output: in a language the app does not support, nothing is spoken in a wrong voice and the person is told", async () => {
    const { speaker, spoken } = speakerWith(voices);
    const events = await finish(speaker, "નિયોન લોન્ચ પ્લાન દર મહિને ઓગણીસ ડોલર છે.");
    return spoken.length === 0 && events.some((e) => /cannot read aloud/.test(e));
  });
  test("speech output: when only some of a reply has a voice, that part is read and the rest is reported", async () => {
    const { speaker, spoken } = speakerWith(voices);
    const events = await finish(speaker, "Neon costs nineteen dollars per month. નિયોન લોન્ચ પ્લાન દર મહિને ઓગણીસ ડોલર છે.");
    return spoken.length === 1 && /^en/.test(spoken[0].lang) && events.some((e) => /cannot read aloud/.test(e));
  });
  test("speech output: before the browser has loaded its voice list, the language tag is still set so it is not read as English", async () => {
    const { speaker, spoken } = speakerWith([]);
    await finish(speaker, "నియాన్ లాంచ్ ప్లాన్ నెలకు ఇరవై డాలర్లు.");
    return spoken.length === 1 && spoken[0].lang === "te-IN" && spoken[0].voice === null;
  });
  test("speech output: Marathi, which shares Hindi's script, is not read in the Hindi voice, and the Indic full stop splits sentences", async () => {
    const marathi = speakerWith([...voices, { name: "Aarohi", lang: "mr-IN" }]);
    const events = await finish(marathi.speaker, "नियॉन ची किंमत काय आहे आणि ते कसे चालते?");
    return marathi.spoken.length === 0 && events.some((e) => /cannot read aloud/.test(e)) && (chunkForSpeech as any)("एक वाक्य यहाँ है। दूसरा वाक्य यहाँ है।", 25).length === 2;
  });
  test("dates: relative time words work in the other supported languages", () => {
    const label = (text: string) => resolveDates(text, now, zone).map((w) => w.label.split(" (")[0]);
    return (
      label("గత వారం నేను ఏమి అడిగాను?").includes("last week") &&
      label("पिछले हफ्ते मैंने क्या पूछा था?").includes("last week") &&
      label("నిన్న నేను ఏమి అడిగాను?").includes("yesterday") &&
      label("గత నెల ఏమి చర్చించాం?").includes("last month") &&
      label("ఈ వారం ఏమి అడిగాను?").includes("this week")
    );
  });
  test("dates: a Telugu 'yesterday' resolves to the previous local day, not to a different one", () => {
    const [w] = resolveDates("నిన్న నేను ఏమి అడిగాను?", now, zone);
    return Boolean(w) && /2026-12-02/.test(w.label) && w.from === "2026-12-01T18:30:00.000Z";
  });
  test("cues: asking about the past or about change is recognised in the other languages, and English still works", () => {
    return (
      memoryCue.test("నేను ఏమి అడిగాను గత వారం?") &&
      memoryCue.test("मैंने क्या पूछा था?") &&
      memoryCue.test("What did I ask last week?") &&
      lastTimeCue.test("పిछली బార") === false &&
      lastTimeCue.test("చివరిసారి మనం ఏమి మాట్లాడాం") &&
      changeCue.test("ఇప్పుడు ధర మారిందా?") &&
      changeCue.test("क्या कीमत अभी बदली है?") &&
      changeCue.test("ధర ఇంకా అదేనా?") &&
      !changeCue.test("Explain how a hash map works") &&
      !memoryCue.test("Explain how a hash map works")
    );
  });
  test("memory: Telugu and Hindi text round-trips through SQLite unchanged and is found by keyword search", () => {
    const found = searchTurns("lang-user", "నియాన్ ధర", "other", 5);
    const hindi = searchTurns("lang-user", "कीमत Render", "other", 5);
    return found.some((t) => t.content === "నియాన్ ధర ఎంత?") && hindi.some((t) => t.content.startsWith("Neon की कीमत")) && ftsQuery("నియాన్ ధర ఎంత") !== "" && ftsQuery("நியான் விலை") !== "";
  });
  test("memory: a question in Telugu about yesterday brings back yesterday's chats written in Telugu and Hindi", async () => {
    const pack = await buildMemoryPack({ userId: "lang-user", conversationId: "asking", text: "నిన్న నేను ఏమి అడిగాను?", now, timezone: zone, embedQuery });
    return /2 messages in 1 conversation/.test(pack.text) && /నియాన్ ధర ఎంత/.test(pack.text) && /कीमत क्या है/.test(pack.text);
  });
  test("prompt: the agent is told to answer in the user's language, keep technical terms in English and follow switches", () => {
    const text = systemPrompt(now, zone, "", "", null);
    return /Reply in the language of the user's latest message/.test(text) && /mixes languages/.test(text) && /technical terms in English/.test(text) && /switch with them/.test(text) && !/has set their language/.test(text);
  });
  test("prompt: a chosen language is strict for every reply, for each of the three languages", () => {
    return [["en", "English"], ["hi", "Hindi"], ["te", "Telugu"]].every(([code, name]) => {
      const text = systemPrompt(now, zone, "", "", { code, name });
      return text.includes(`fixed the reply language to ${name}`) && text.includes(`entirely in ${name}, whatever language the latest message is written in`) && /even if the user asks for another language/.test(text) && !/does not make its language clear/.test(text);
    });
  });
  test("prompt: the model is told not to explain which language it is answering in", () => {
    return /Never comment on the language you are using or why you chose it/.test(systemPrompt(now, zone, "", "", null)) && /Never comment on the language you are using/.test(systemPrompt(now, zone, "", "", { code: "hi", name: "Hindi" }));
  });
  test("thinking: plain questions think minimally, only questions with fetched evidence think a little, and a fixed setting wins", () => {
    return thinkingFor("auto", "", "") === "minimal" && thinkingFor("auto", "some memory", "") === "minimal" && thinkingFor("auto", "", "evidence") === "low" && thinkingFor("high", "", "") === "high" && thinkingFor("minimal", "memory", "evidence") === "minimal";
  });
  test("prompt: Auto Detect sets no fixed language, so each message is answered in its own language", () => {
    const text = systemPrompt(now, zone, "", "", null);
    return !/fixed the reply language/.test(text) && /Reply in the language of the user's latest message/.test(text);
  });
}
