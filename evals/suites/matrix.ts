import { createSpeaker } from "../../public/js/speaker.js";
import { createDictation } from "../../public/js/dictation.js";
import { micLocale } from "../../public/js/languages.js";
import type { Register } from "./util.js";

const samples: Record<string, string> = {
  en: "The Launch plan costs nineteen dollars a month.",
  hi: "लॉन्च प्लान की कीमत हर महीने उन्नीस डॉलर है।",
  te: "లాంచ్ ప్లాన్ ధర నెలకు పంతొమ్మిది డాలర్లు.",
};
const locales: Record<string, string> = { en: "en-IN", hi: "hi-IN", te: "te-IN" };

class Utter {
  voice: any = null;
  lang = "";
  onend: (() => void) | null = null;
  onerror: ((e: any) => void) | null = null;
  constructor(public text: string) {}
}

function speakerWith(voiceLangs: string[]) {
  const spoken: Utter[] = [];
  const synth = {
    speak(u: Utter) {
      spoken.push(u);
      setTimeout(() => u.onend?.(), 0);
    },
    cancel() {},
    pause() {},
    resume() {},
    getVoices: () => voiceLangs.map((lang) => ({ name: `v-${lang}`, lang })),
  };
  const speaker = (createSpeaker as any)({ speechSynthesis: synth, SpeechSynthesisUtterance: Utter, navigator: { language: "en-US" } }, null);
  return { speaker, spoken };
}

const finished = (speaker: any, text: string, hint: string | null = null) =>
  new Promise<string[]>((resolve) => {
    const notes: string[] = [];
    speaker.play("m", text, (state: string, detail?: string) => {
      if (detail) notes.push(detail);
      if (state === "idle") resolve(notes);
    }, hint);
  });

class Rec {
  static all: Rec[] = [];
  lang = "";
  continuous = false;
  interimResults = false;
  onstart: any;
  onend: any;
  onerror: any;
  onresult: any;
  constructor() {
    Rec.all.push(this);
  }
  start() {
    setTimeout(() => this.onstart?.(), 0);
  }
  stop() {}
  abort() {}
}

export default function register(test: Register) {
  for (const code of ["en", "hi", "te"]) {
    test(`matrix ${code}: speaker reads ${code} text with the matching ${locales[code]} voice`, async () => {
      const { speaker, spoken } = speakerWith(["en-IN", "hi-IN", "te-IN"]);
      const notes = await finished(speaker, samples[code]);
      return spoken.length >= 1 && spoken.every((u) => u.lang === locales[code] && u.voice?.lang === locales[code]) && notes.length === 0;
    });
    test(`matrix ${code}: with no ${locales[code]} voice installed, the person is told and no other voice is used`, async () => {
      const others = ["en-IN", "hi-IN", "te-IN"].filter((l) => l !== locales[code]);
      const { speaker, spoken } = speakerWith(others);
      const notes = await finished(speaker, samples[code]);
      return spoken.length === 0 && notes.length === 1 && notes[0].length > 10;
    });
    test(`matrix ${code}: the microphone is configured for ${locales[code]} when ${code} is chosen`, async () => {
      Rec.all = [];
      const d = (createDictation as any)({ getLang: () => micLocale(code, "en-US"), onText() {}, onState() {}, onError() {}, win: { SpeechRecognition: Rec, isSecureContext: true, navigator: { language: "en-US" } } });
      d.start();
      await new Promise((r) => setTimeout(r, 10));
      d.abort();
      return Rec.all.length >= 1 && Rec.all[0].lang === locales[code];
    });
  }
  test("matrix: switching language between messages switches the voice with it", async () => {
    const { speaker, spoken } = speakerWith(["en-IN", "hi-IN", "te-IN"]);
    await finished(speaker, samples.te);
    await finished(speaker, samples.en);
    await finished(speaker, samples.hi);
    return spoken.map((u) => u.lang).join() === "te-IN,en-IN,hi-IN";
  });
  test("matrix: one reply that mixes Telugu and English is read sentence by sentence in the right voices", async () => {
    const { speaker, spoken } = speakerWith(["en-IN", "hi-IN", "te-IN"]);
    await finished(speaker, `${samples.te} ${samples.en}`);
    return spoken.length === 2 && spoken[0].lang === "te-IN" && spoken[1].lang === "en-IN";
  });
}
