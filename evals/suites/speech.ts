import { audioFromResponse, createSpeechService, SpeechError, synthesize, wavFromPcm } from "../../src/speech.js";
import { createSpeaker } from "../../public/js/speaker.js";
import type { Register } from "./util.js";

const b64 = (bytes: Buffer) => bytes.toString("base64");
const pcm = Buffer.from([1, 0, 2, 0, 3, 0, 4, 0]);
const okResponse = (mimeType: string, bytes: Buffer) => ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ inlineData: { mimeType, data: b64(bytes) } }] } }] }) }) as any;
const options = (fetchImpl: any, extra: object = {}) => ({ apiKey: "key-123", model: "tts-model", voice: "Kore", fetchImpl, ...extra });
const fails = async (run: () => Promise<unknown>, status: number) => {
  try {
    await run();
    return false;
  } catch (error) {
    return error instanceof SpeechError && error.status === status;
  }
};

class FakeAudio {
  static all: FakeAudio[] = [];
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  paused = false;
  played = 0;
  pausedCalls = 0;
  static failPlay = false;
  constructor(public src: string) {
    FakeAudio.all.push(this);
  }
  async play() {
    if (FakeAudio.failPlay) throw new Error("blocked");
    this.played++;
    this.paused = false;
  }
  pause() {
    this.paused = true;
    this.pausedCalls++;
  }
}

class Utter {
  voice: any = null;
  lang = "";
  rate = 1;
  onend: (() => void) | null = null;
  onerror: ((e: any) => void) | null = null;
  constructor(public text: string) {}
}

function setup(fetchAudio: (text: string, signal: AbortSignal) => Promise<unknown>, enabled = true) {
  FakeAudio.all = [];
  FakeAudio.failPlay = false;
  const spoken: Utter[] = [];
  const revoked: string[] = [];
  const synth = {
    speak(u: Utter) {
      spoken.push(u);
      setTimeout(() => u.onend?.(), 0);
    },
    cancel() {},
    pause() {},
    resume() {},
    getVoices: () => [
      { name: "Rishi", lang: "en-IN" },
      { name: "Geeta", lang: "te-IN" },
    ],
  };
  let n = 0;
  const win: any = { speechSynthesis: synth, SpeechSynthesisUtterance: Utter, Audio: FakeAudio, navigator: { language: "en-IN" }, URL: { createObjectURL: () => `blob:${++n}`, revokeObjectURL: (u: string) => revoked.push(u) } };
  const speaker = (createSpeaker as any)(win, { languages: new Set(["te"]), enabled: () => enabled, fetchAudio });
  return { speaker, spoken, revoked };
}

const until = async (check: () => boolean, ms = 500) => {
  const end = Date.now() + ms;
  while (Date.now() < end && !check()) await new Promise((r) => setTimeout(r, 5));
  return check();
};

const telugu = "నియాన్ లాంచ్ ప్లాన్ నెలకు పంతొమ్మిది డాలర్లు.";
const teluguTwo = "రెండర్ ప్లాన్ నెలకు ఏడు డాలర్లు మాత్రమే.";

export default function register(test: Register) {
  test("speech: raw audio is wrapped in a valid 24 kHz mono 16-bit WAV header, and ready-made WAV passes through", () => {
    const wav = wavFromPcm(pcm);
    const same = audioFromResponse(okResponse("audio/wav", wav).json.call(null) && { candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/wav", data: b64(wav) } }] } }] });
    return wav.length === 44 + pcm.length && wav.toString("ascii", 0, 4) === "RIFF" && wav.toString("ascii", 8, 12) === "WAVE" && wav.readUInt32LE(24) === 24000 && wav.readUInt16LE(22) === 1 && wav.readUInt16LE(34) === 16 && wav.readUInt32LE(40) === pcm.length && same.equals(wav);
  });
  test("speech: PCM returned with a rate in its mime type is wrapped at that rate, and an empty response is an error", () => {
    const wav = audioFromResponse({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "audio/L16;codec=pcm;rate=16000", data: b64(pcm) } }] } }] });
    let empty = false;
    try {
      audioFromResponse({ candidates: [] });
    } catch (error) {
      empty = error instanceof SpeechError && error.status === 502;
    }
    return wav.readUInt32LE(24) === 16000 && wav.subarray(44).equals(pcm) && empty;
  });
  test("speech: the Gemini request names the model, voice, audio output and key, and returns the audio", async () => {
    let seen: any = null;
    const audio = await synthesize("నమస్కారం", options(async (url: string, init: any) => {
      seen = { url, key: init.headers["x-goog-api-key"], body: JSON.parse(init.body) };
      return okResponse("audio/wav", wavFromPcm(pcm));
    }));
    return /models\/tts-model:generateContent$/.test(seen.url) && seen.key === "key-123" && seen.body.generationConfig.responseModalities[0] === "AUDIO" && seen.body.generationConfig.speechConfig.voiceConfig.voice === "Kore" && seen.body.contents[0].parts[0].text === "నమస్కారం" && audio.length === 44 + pcm.length;
  });
  test("speech: a missing key, a busy service and a network failure give clear errors instead of crashes", async () => {
    const noKey = await fails(() => synthesize("hello", { ...options(async () => okResponse("audio/wav", pcm)), apiKey: undefined }), 503);
    const busy = await fails(() => synthesize("hello", options(async () => ({ ok: false, status: 429 }))), 429);
    const refused = await fails(() => synthesize("hello", options(async () => ({ ok: false, status: 400 }))), 502);
    const down = await fails(() => synthesize("hello", options(async () => {
      throw new Error("offline");
    })), 502);
    return noKey && busy && refused && down;
  });
  test("speech: a repeated sentence is served from the cache without another paid call", async () => {
    let calls = 0;
    const service = createSpeechService(options(async () => {
      calls++;
      return okResponse("audio/wav", wavFromPcm(pcm));
    }));
    const a = await service.speak("one sentence");
    const b = await service.speak("  one sentence ");
    return calls === 1 && !a.cached && b.cached && a.audio.equals(b.audio);
  });
  test("speech: the cache is bounded and the request rate is limited per minute", async () => {
    let calls = 0;
    let clock = 0;
    const service = createSpeechService({ ...options(async () => {
      calls++;
      return okResponse("audio/wav", wavFromPcm(pcm));
    }), cacheEntries: 2, perMinute: 3, now: () => clock });
    await service.speak("a one");
    await service.speak("b two");
    await service.speak("c three");
    const limited = await fails(() => service.speak("d four"), 429);
    clock = 61_000;
    await service.speak("a one");
    return limited && calls === 4;
  });
  test("speech: empty and oversized text is refused before any call", async () => {
    let calls = 0;
    const service = createSpeechService(options(async () => {
      calls++;
      return okResponse("audio/wav", pcm);
    }));
    return (await fails(() => service.speak("   "), 400)) && (await fails(() => service.speak("x".repeat(601)), 413)) && calls === 0;
  });
  test("natural voice: Telugu is fetched from the server and played, while English stays on the device voice", async () => {
    const asked: string[] = [];
    const { speaker, spoken } = setup(async (text) => {
      asked.push(text);
      return { size: 5 };
    });
    const events: string[] = [];
    speaker.play("r", `${telugu} Render starts at seven dollars per month.`, (s: string) => events.push(s));
    await until(() => FakeAudio.all.length === 1);
    FakeAudio.all[0].onended?.();
    await until(() => spoken.length === 1 && events.includes("idle"));
    return asked.length === 1 && asked[0] === telugu && FakeAudio.all[0].played === 1 && spoken.length === 1 && /^en/.test(spoken[0].lang) && events[0] === "playing" && events[events.length - 1] === "idle";
  });
  test("natural voice: neighbouring Telugu sentences are sent together, and the next piece is fetched while one is playing", async () => {
    const asked: string[] = [];
    const { speaker } = setup(async (text) => {
      asked.push(text);
      return { size: 5 };
    });
    speaker.play("r", `${telugu} ${teluguTwo}`, () => {});
    await until(() => FakeAudio.all.length === 1);
    const merged = asked.length === 1 && asked[0].includes("రెండర్");
    const long = `${"నియాన్ ప్లాన్ నెలకు ఇరవై డాలర్లు ఉంటుంది. ".repeat(25)}`;
    const second = setup(async (text) => {
      asked.push(text);
      return { size: 5 };
    });
    asked.length = 0;
    second.speaker.play("r2", long, () => {});
    await until(() => FakeAudio.all.length >= 1);
    await until(() => asked.length >= 2);
    return merged && asked.length >= 2 && asked.every((t) => t.length <= 450);
  });
  test("natural voice: if the service fails, the device voice reads it and the person is told once", async () => {
    const { speaker, spoken } = setup(async () => {
      throw new Error("down");
    });
    const notes: string[] = [];
    const events: string[] = [];
    speaker.play("r", `${telugu} ${teluguTwo.replace("రెండర్", "సూపర్‌బేస్")} `, (s: string, d?: string) => {
      events.push(s);
      if (d) notes.push(d);
    });
    await until(() => events.includes("idle"));
    return spoken.length >= 1 && spoken.every((u) => u.lang === "te-IN" && u.voice?.name === "Geeta") && notes.filter((n) => /natural voice is unavailable/.test(n)).length === 1;
  });
  test("natural voice: a browser that blocks audio playback falls back to the device voice", async () => {
    const { speaker, spoken } = setup(async () => ({ size: 5 }));
    FakeAudio.failPlay = true;
    const events: string[] = [];
    speaker.play("r", telugu, (s: string) => events.push(s));
    await until(() => events.includes("idle"));
    return spoken.length === 1 && spoken[0].voice?.name === "Geeta";
  });
  test("natural voice: pause, resume and stop act on the playing audio, release it and cancel pending requests", async () => {
    let signal: AbortSignal | null = null;
    const { speaker, revoked } = setup(async (_text, s) => {
      signal = s;
      return { size: 5 };
    });
    speaker.play("r", telugu, () => {});
    await until(() => FakeAudio.all.length === 1);
    const audio = FakeAudio.all[0];
    speaker.pause();
    const paused = audio.paused && speaker.status === "paused";
    speaker.resume();
    const resumed = !audio.paused && speaker.status === "playing";
    speaker.stop();
    return paused && resumed && audio.paused && speaker.status === "idle" && (signal as any)?.aborted === true && revoked.length === 1;
  });
  test("natural voice: when switched off, Telugu is read by the device voice and the server is never called", async () => {
    let calls = 0;
    const { speaker, spoken } = setup(async () => {
      calls++;
      return { size: 5 };
    }, false);
    const events: string[] = [];
    speaker.play("r", telugu, (s: string) => events.push(s));
    await until(() => events.includes("idle"));
    return calls === 0 && FakeAudio.all.length === 0 && spoken.length === 1 && spoken[0].voice?.name === "Geeta";
  });
}
