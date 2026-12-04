import { idleFor, resetActivity, touch } from "../../src/activity.js";
import { thinkingFor } from "../../src/agent.js";
import { changeCue } from "../../src/search/prefetch.js";
import { checkGeminiKey, checkGroqKey, groqKeyShape, pickGroqModels, keyShape } from "../../src/keycheck.js";
import { createGroqTranscriber, createTranscriber, isWav, textFromResponse, TranscribeError } from "../../src/transcribe.js";
import { wavFromPcm } from "../../src/speech.js";
import { createCloudDictation, createSegmenter, downsample, encodeWav } from "../../public/js/cloud-dictation.js";
import type { Register } from "./util.js";

const wav = wavFromPcm(Buffer.alloc(200, 1));
const reply = (text: string) => ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }) }) as any;
const fails = async (run: () => Promise<unknown>, status: number) => {
  try {
    await run();
    return false;
  } catch (error) {
    return error instanceof TranscribeError && error.status === status;
  }
};
const until = async (check: () => boolean, ms = 500) => {
  const end = Date.now() + ms;
  while (Date.now() < end && !check()) await new Promise((r) => setTimeout(r, 5));
  return check();
};

class FakeContext {
  static last: FakeContext;
  sampleRate = 16000;
  state = "running";
  node: any = null;
  closed = false;
  destination = {};
  constructor() {
    FakeContext.last = this;
  }
  createMediaStreamSource() {
    return { connect() {}, disconnect() {} };
  }
  createScriptProcessor() {
    this.node = { connect() {}, disconnect() {}, onaudioprocess: null };
    return this.node;
  }
  createGain() {
    return { gain: { value: 1 }, connect() {}, disconnect() {} };
  }
  close() {
    this.closed = true;
  }
}

const block = (level: number) => ({ inputBuffer: { getChannelData: () => new Float32Array(2048).fill(level) } });
const talk = (blocks: number) => {
  for (let i = 0; i < blocks; i++) FakeContext.last.node.onaudioprocess(block(0.2));
};
const hush = (blocks: number) => {
  for (let i = 0; i < blocks; i++) FakeContext.last.node.onaudioprocess(block(0));
};

function rig(options: { transcribe?: (b: any) => Promise<string>; deny?: boolean; watchdogMs?: number; gate?: Promise<void> } = {}) {
  const tracks = { stopped: 0 };
  const win: any = {
    AudioContext: FakeContext,
    Blob: class {
      constructor(public parts: any[], public opts: any) {}
    },
    isSecureContext: true,
    navigator: {
      mediaDevices: {
        getUserMedia: async () => {
          if (options.gate) await options.gate;
          if (options.deny) throw Object.assign(new Error("no"), { name: "NotAllowedError" });
          return { getTracks: () => [{ stop: () => tracks.stopped++ }] };
        },
      },
    },
  };
  const states: string[] = [];
  const texts: string[] = [];
  const errors: string[] = [];
  const levels: number[] = [];
  const sent: any[] = [];
  const dictation = createCloudDictation({
    transcribe: (async (wav: any) => {
      sent.push(wav);
      return options.transcribe ? options.transcribe(wav) : `phrase${sent.length}`;
    }) as any,
    onText: (t: string) => texts.push(t),
    onState: (s: string) => states.push(s),
    onError: (m: string) => errors.push(m),
    onLevel: (l: number) => levels.push(l),
    watchdogMs: options.watchdogMs ?? 60_000,
    win,
  });
  return { dictation, states, texts, errors, tracks, levels, sent };
}

export default function register(test: Register) {
  test("transcribe: the request sends the audio inline with an instruction to keep each language in its own script", async () => {
    let seen: any = null;
    const text = await createTranscriber({ apiKey: "k", model: "m", fetchImpl: (async (url: string, init: any) => {
      seen = { url, key: init.headers["x-goog-api-key"], body: JSON.parse(init.body) };
      return reply("  నమస్కారం   hello ");
    }) as any }).transcribe(wav);
    const parts = seen.body.contents[0].parts;
    return text === "నమస్కారం hello" && /models\/m:generateContent$/.test(seen.url) && seen.key === "k" && /native script/.test(parts[0].text) && parts[1].inlineData.mimeType === "audio/wav" && Buffer.from(parts[1].inlineData.data, "base64").equals(wav);
  });
  test("transcribe: the request asks for minimal thinking for speed, and falls back once if the model rejects it", async () => {
    const bodies: any[] = [];
    const t = createTranscriber({ apiKey: "k", model: "m", fetchImpl: (async (_url: string, init: any) => {
      const body = JSON.parse(init.body);
      bodies.push(body);
      return body.generationConfig.thinkingConfig ? ({ ok: false, status: 400 } as any) : reply("ok");
    }) as any });
    const first = await t.transcribe(wav);
    const second = await t.transcribe(wav);
    return first === "ok" && second === "ok" && bodies.length === 3 && bodies[0].generationConfig.thinkingConfig.thinkingLevel === "minimal" && !bodies[1].generationConfig.thinkingConfig && !bodies[2].generationConfig.thinkingConfig;
  });
  test("auto mic: a long run of speech is cut at a short dip instead of waiting for a full pause", () => {
    const seg = createSegmenter({ rate: 16000 });
    const loud = new Float32Array(2048).fill(0.2);
    const quiet = new Float32Array(2048);
    let cut: Float32Array | null = null;
    for (let i = 0; i < 45; i++) seg.feed(loud);
    const early = seg.feed(quiet) === null;
    cut = seg.feed(quiet);
    return early && cut !== null && cut.length >= 45 * 2048;
  });
  test("speed: with GEMINI_THINKING=auto, a question thinks minimally unless fresh evidence was fetched", () =>
    thinkingFor("auto", "", "") === "minimal" && thinkingFor("auto", "some memory", "") === "minimal" && thinkingFor("auto", "", "evidence") === "low" && thinkingFor("high", "", "") === "high");
  test("speed: everyday words like now, today, latest and right now no longer trigger a pre-search, in any of the three languages", () =>
    !changeCue.test("Can you tell me what language I'm speaking right now?") &&
    !changeCue.test("What is the latest price today?") &&
    !changeCue.test("अभी मेरा साथ क्या-क्या बात हुआ है आज, बता सकते हो क्या आप?") &&
    !changeCue.test("ఇప్పుడు నేను ఏ భాష మాట్లాడుతున్నాను?") &&
    changeCue.test("Has Neon changed its pricing since Monday?") &&
    changeCue.test("क्या कीमत बदली है?") &&
    changeCue.test("ధర మారిందా?"));
  test("speed: background memory jobs wait until the chat has been quiet for a while", () => {
    resetActivity();
    const quietAtStart = idleFor(15000, 1_000_000);
    touch(1_000_000);
    const busyNow = !idleFor(15000, 1_005_000);
    return quietAtStart && busyNow && idleFor(15000, 1_015_001);
  });
  test("auto mic: very short utterances are merged into one request instead of one request each", () => {
    const seg = createSegmenter({ rate: 16000 });
    const loud = new Float32Array(2048).fill(0.2);
    const quiet = new Float32Array(2048);
    const cuts: Float32Array[] = [];
    for (let word = 0; word < 3; word++) {
      for (let i = 0; i < 4; i++) seg.feed(loud);
      for (let i = 0; i < 5; i++) {
        const out = seg.feed(quiet);
        if (out) cuts.push(out);
      }
    }
    return cuts.length === 1 && cuts[0].length >= 12 * 2048;
  });
  test("transcribe: if the model refuses audio, a fallback model is tried once and then remembered", async () => {
    const urls: string[] = [];
    const t = createTranscriber({ apiKey: "k", model: "main-lite", fallbackModel: "backup", fetchImpl: (async (url: string) => {
      urls.push(url);
      return /main-lite/.test(url) ? ({ ok: false, status: 404, text: async () => JSON.stringify({ error: { message: "model not found" } }) } as any) : reply("hello");
    }) as any });
    const first = await t.transcribe(wav);
    const before = urls.length;
    const second = await t.transcribe(wav);
    return first === "hello" && second === "hello" && before === 3 && urls.length === before + 1 && /backup/.test(urls[urls.length - 1]);
  });
  test("transcribe: when every attempt is refused, the person sees the status and Google's reason", async () => {
    const t = createTranscriber({ apiKey: "k", model: "m", fetchImpl: (async () => ({ ok: false, status: 400, text: async () => JSON.stringify({ error: { message: "Unsupported audio format" } }) })) as any });
    try {
      await t.transcribe(wav);
      return false;
    } catch (error) {
      return error instanceof TranscribeError && /refused the request \(400: Unsupported audio format\)/.test(error.message);
    }
  });
  test("key check: normal Google key shapes pass, and odd ones are described without printing the key", () => {
    const aiza = `AIza${"a".repeat(35)}`;
    const aq = `AQ.${"b".repeat(48)}`;
    const cut = "b".repeat(50);
    return keyShape(aiza) === "ok" && keyShape(aq) === "ok" && keyShape(undefined) === "missing" && /unexpected shape \(50 characters/.test(keyShape(cut)) && !keyShape(cut).includes(cut) && /extra spaces or quotes/.test(keyShape(` ${aiza}`));
  });
  test("key check: an invalid key is reported with advice, and a valid key is accepted", async () => {
    const bad = await checkGeminiKey("x".repeat(50), (async () => ({ ok: false, status: 400, text: async () => JSON.stringify({ error: { message: "API key not valid. Please pass a valid API key." } }) })) as any);
    const good = await checkGeminiKey(`AIza${"a".repeat(35)}`, (async () => ({ ok: true, status: 200 })) as any);
    const offline = await checkGeminiKey(`AIza${"a".repeat(35)}`, (async () => {
      throw new Error("offline");
    }) as any);
    return !bad.ok && /not valid/.test(bad.message) && /Google AI Studio/.test(bad.message) && good.ok && offline.ok;
  });
  test("groq key check: bad keys are explained, good keys accepted, missing models named", async () => {
    const key = `gsk_${"a".repeat(40)}`;
    const bad = await checkGroqKey("x".repeat(30), [], (async () => ({ ok: false, status: 401 })) as any);
    const good = await checkGroqKey(key, ["m1"], (async () => ({ ok: true, status: 200, json: async () => ({ data: [{ id: "m1" }] }) })) as any);
    const gone = await checkGroqKey(key, ["m1", "m2"], (async () => ({ ok: true, status: 200, json: async () => ({ data: [{ id: "m1" }] }) })) as any);
    const offline = await checkGroqKey(key, [], (async () => {
      throw new Error("offline");
    }) as any);
    return !bad.ok && /Groq console/.test(bad.message) && good.ok && good.message === "Groq key accepted." && /m2/.test(gone.message) && !/m1,/.test(gone.message) && offline.ok && groqKeyShape(key) === "ok" && groqKeyShape(undefined) === "missing";
  });
  test("groq models: a missing chat model is replaced by an available one, whisper models are matched", async () => {
    const ids = ["openai/gpt-oss-20b", "whisper-large-v3", "playai-tts", "openai/gpt-oss-120b"];
    const a = pickGroqModels(ids, "llama-3.3-70b-versatile", "whisper-large-v3-turbo", "whisper-large-v3");
    const b = pickGroqModels(["llama-3.3-70b-versatile", "whisper-large-v3-turbo", "whisper-large-v3"], "llama-3.3-70b-versatile", "whisper-large-v3", "whisper-large-v3-turbo");
    const c = pickGroqModels(["foo-chat", "whisper-large-v3"], "x", "y", "z");
    return a.chat === "openai/gpt-oss-120b" && a.transcribe === "whisper-large-v3" && b.chat === "llama-3.3-70b-versatile" && b.transcribe === "whisper-large-v3" && b.fallback === "whisper-large-v3-turbo" && c.chat === "foo-chat";
  });
  test("groq transcribe: sends multipart audio without a language, returns text, falls back to the second model", async () => {
    const seen: any[] = [];
    const t = createGroqTranscriber({
      apiKey: "k",
      model: "a",
      fallbackModel: "b",
      fetchImpl: (async (_url: string, init: any) => {
        const model = init.body.get("model");
        seen.push({ model, language: init.body.get("language"), auth: init.headers.Authorization, file: init.body.get("file") instanceof Blob });
        if (model === "a") return { ok: false, status: 404, text: async () => JSON.stringify({ error: { message: "model not found" } }) };
        return { ok: true, status: 200, json: async () => ({ text: "  నమస్కారం   hello " }) };
      }) as any,
    });
    const text = await t.transcribe(wav);
    const again = await t.transcribe(wav);
    return text === "నమస్కారం hello" && again === text && seen[0].model === "a" && seen[1].model === "b" && seen[2].model === "b" && seen.every((x) => x.language === null && x.auth === "Bearer k" && x.file);
  });
  test("groq transcribe: a wrong language guess is re-read as Telugu, Hindi or English and the most confident valid one wins", async () => {
    const calls: Array<string | null> = [];
    const t = createGroqTranscriber({
      apiKey: "k",
      model: "a",
      fetchImpl: (async (_url: string, init: any) => {
        const language = init.body.get("language");
        calls.push(language);
        const answer = (text: string, lp: number, lang?: string) => ({ ok: true, status: 200, json: async () => ({ text, language: lang, segments: [{ avg_logprob: lp }] }) });
        if (!language) return answer("Núvú í Róðsjú", -0.4, "icelandic");
        if (language === "te") return answer("నువ్వు ఎలా ఉన్నావు", -0.2);
        if (language === "hi") return answer("नुव्वु एला", -0.9);
        return answer("Nuvvu ela", -1.5);
      }) as any,
    });
    const text = await t.transcribe(wav);
    const fine = createGroqTranscriber({ apiKey: "k", model: "a", fetchImpl: (async () => ({ ok: true, status: 200, json: async () => ({ text: "नमस्ते दोस्त", language: "hindi", segments: [] }) })) as any });
    return text === "నువ్వు ఎలా ఉన్నావు" && calls.length === 4 && calls.slice(1).sort().join() === "en,hi,te" && (await fine.transcribe(wav)) === "नमस्ते दोस्त";
  });
  test("groq transcribe: invalid key, busy, keyless and non-WAV give clear errors", async () => {
    const mk = (status: number) => createGroqTranscriber({ apiKey: "k", model: "a", fetchImpl: (async () => ({ ok: false, status, text: async () => JSON.stringify({ error: { message: "Invalid API Key" } }) })) as any });
    let message = "";
    try {
      await mk(401).transcribe(wav);
    } catch (error) {
      message = (error as Error).message;
    }
    return /401/.test(message) && /Invalid API Key/.test(message) && (await fails(() => mk(429).transcribe(wav), 429)) && (await fails(() => createGroqTranscriber({ apiKey: undefined, model: "a" }).transcribe(wav), 503)) && (await fails(() => mk(401).transcribe(Buffer.alloc(100)), 415));
  });
  test("transcribe: non-WAV, oversized, keyless, busy and unreachable cases give clear errors", async () => {
    const ok = createTranscriber({ apiKey: "k", model: "m", fetchImpl: (async () => reply("x")) as any });
    const notWav = await fails(() => ok.transcribe(Buffer.alloc(100)), 415);
    const big = await fails(() => ok.transcribe(Buffer.concat([wav, Buffer.alloc(10 * 1024 * 1024)])), 413);
    const noKey = await fails(() => createTranscriber({ apiKey: undefined, model: "m" }).transcribe(wav), 503);
    const busy = await fails(() => createTranscriber({ apiKey: "k", model: "m", fetchImpl: (async () => ({ ok: false, status: 429 })) as any }).transcribe(wav), 429);
    const down = await fails(() => createTranscriber({ apiKey: "k", model: "m", fetchImpl: (async () => {
      throw new Error("offline");
    }) as any }).transcribe(wav), 502);
    return notWav && big && noKey && busy && down;
  });
  test("transcribe: silence returns an empty string and recordings are rate limited per minute", async () => {
    let clock = 0;
    const t = createTranscriber({ apiKey: "k", model: "m", perMinute: 2, now: () => clock, fetchImpl: (async () => reply("")) as any });
    const empty = (await t.transcribe(wav)) === "";
    await t.transcribe(wav);
    const limited = await fails(() => t.transcribe(wav), 429);
    clock = 61_000;
    return empty && limited && (await t.transcribe(wav)) === "" && isWav(wav) && textFromResponse({ candidates: [{ content: { parts: [{ text: "a" }, { text: "b" }] } }] }) === "a b";
  });
  test("transcribe: encodeWav writes a 16 kHz mono 16-bit header and clamps samples", () => {
    const buffer = Buffer.from(encodeWav(new Float32Array([0, 1, -1, 2]), 16000));
    return buffer.length === 44 + 8 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.readUInt32LE(24) === 16000 && buffer.readUInt16LE(34) === 16 && buffer.readInt16LE(46) === 32767 && buffer.readInt16LE(48) === -32768 && buffer.readInt16LE(50) === 32767;
  });
  test("transcribe: downsampling averages 48 kHz audio to a third as many 16 kHz samples", () => {
    const out = downsample(new Float32Array([1, 1, 1, 0, 0, 0, 1, 0, 1]), 48000, 16000);
    return out.length === 3 && out[0] === 1 && out[1] === 0 && Math.abs(out[2] - 2 / 3) < 1e-6;
  });
  test("auto mic: the segmenter cuts a phrase at a pause, ignores silence, and flushes the tail", () => {
    const seg = createSegmenter({ rate: 16000 });
    const loud = new Float32Array(2048).fill(0.2);
    const quiet = new Float32Array(2048);
    let cuts = 0;
    for (let i = 0; i < 20; i++) if (seg.feed(quiet)) cuts++;
    for (let i = 0; i < 10; i++) seg.feed(loud);
    let phrase: Float32Array | null = null;
    for (let i = 0; i < 6; i++) phrase = seg.feed(quiet) || phrase;
    for (let i = 0; i < 3; i++) seg.feed(loud);
    const tail = seg.flush();
    return cuts === 0 && phrase !== null && phrase.length >= 10 * 2048 && tail !== null && tail.length >= 3 * 2048 && seg.flush() === null;
  });
  test("auto mic: quiet microphones still work, because the speech threshold follows the room's noise level", () => {
    const quietSpeech = createSegmenter({ rate: 16000 });
    const soft = new Float32Array(2048).fill(0.006);
    const silent = new Float32Array(2048);
    let softCuts = 0;
    for (let i = 0; i < 4; i++) quietSpeech.feed(silent);
    for (let i = 0; i < 12; i++) quietSpeech.feed(soft);
    for (let i = 0; i < 6; i++) if (quietSpeech.feed(silent)) softCuts++;
    const noisy = createSegmenter({ rate: 16000 });
    const hum = new Float32Array(2048).fill(0.01);
    const voice = new Float32Array(2048).fill(0.15);
    let humCuts = 0;
    for (let i = 0; i < 60; i++) if (noisy.feed(hum)) humCuts++;
    for (let i = 0; i < 12; i++) noisy.feed(voice);
    let voiceCuts = 0;
    for (let i = 0; i < 8; i++) if (noisy.feed(hum)) voiceCuts++;
    return softCuts === 1 && humCuts === 0 && voiceCuts === 1;
  });
  test("auto mic: if no phrase was detected but there was some sound, the whole recording is sent instead of nothing", async () => {
    const r = rig();
    await r.dictation.start();
    for (let i = 0; i < 20; i++) FakeContext.last.node.onaudioprocess(block(0.002));
    r.dictation.stop();
    await until(() => r.states.includes("idle"));
    return r.sent.length === 1 && r.texts.join() === "phrase1";
  });
  test("auto mic: every phrase is amplified before sending so quiet microphones are still understood", async () => {
    const r = rig();
    await r.dictation.start();
    for (let i = 0; i < 10; i++) FakeContext.last.node.onaudioprocess(block(0.05));
    r.dictation.stop();
    await until(() => r.sent.length === 1);
    const view = new DataView(r.sent[0].parts[0]);
    let top = 0;
    for (let i = 44; i + 1 < view.byteLength; i += 2) top = Math.max(top, Math.abs(view.getInt16(i, true)));
    return top > 0.6 * 32767 && top <= 0.75 * 32767;
  });
  test("auto mic: if the browser never delivers audio, the person is told and the microphone is released", async () => {
    const r = rig({ watchdogMs: 30 });
    await r.dictation.start();
    await new Promise((x) => setTimeout(x, 80));
    return r.errors.length === 1 && /not delivering microphone audio/.test(r.errors[0]) && r.states[r.states.length - 1] === "idle" && r.tracks.stopped === 1 && !r.dictation.active;
  });
  test("auto mic: a microphone that delivers only silence is reported after a few seconds", async () => {
    const r = rig();
    await r.dictation.start();
    hush(30);
    const warned = r.errors.length === 1 && /cannot hear any sound/.test(r.errors[0]);
    r.dictation.abort();
    return warned;
  });
  test("auto mic: a phrase is sent for transcription at the pause, so words appear while still recording", async () => {
    const r = rig();
    await r.dictation.start();
    talk(10);
    hush(6);
    await until(() => r.texts.length === 1);
    const live = r.dictation.active && r.texts[0] === "phrase1" && r.sent.length === 1;
    talk(4);
    r.dictation.stop();
    await until(() => r.states.includes("idle"));
    return live && r.texts.join("|") === "phrase1|phrase1 phrase2" && r.states.join() === "listening,working,idle" && r.tracks.stopped === 1 && FakeContext.last.closed && r.levels.length > 0 && r.levels.every((l) => l >= 0 && l <= 1);
  });
  test("auto mic: stopping with nothing pending finishes at once, and each phrase is sent as a WAV", async () => {
    const r = rig();
    await r.dictation.start();
    talk(10);
    hush(6);
    await until(() => r.texts.length === 1);
    r.dictation.stop();
    return r.states.join() === "listening,idle" && r.sent.length === 1 && r.sent[0].opts.type === "audio/wav";
  });
  test("auto mic: phrases that finish out of order are shown in the order they were spoken", async () => {
    const releases: Array<(v: string) => void> = [];
    const r = rig({ transcribe: () => new Promise<string>((res) => releases.push(res)) });
    await r.dictation.start();
    talk(10);
    hush(6);
    talk(10);
    hush(6);
    await until(() => releases.length === 2);
    releases[1]("second");
    await new Promise((x) => setTimeout(x, 15));
    const early = r.texts.length === 0;
    releases[0]("first");
    await until(() => r.texts.length > 0);
    return early && r.texts[r.texts.length - 1] === "first second";
  });
  test("auto mic: a failed phrase is reported once, other phrases still arrive, and it ends idle", async () => {
    let n = 0;
    const r = rig({ transcribe: async () => {
      n++;
      if (n <= 2) throw new Error("The transcription service is busy. Try again in a moment.");
      return "ok";
    } });
    await r.dictation.start();
    talk(10);
    hush(6);
    talk(10);
    hush(6);
    talk(10);
    r.dictation.stop();
    await until(() => r.states.includes("idle"));
    return r.errors.length === 1 && r.errors[0] === "The transcription service is busy. Try again in a moment." && r.texts[r.texts.length - 1] === "ok";
  });
  test("fix mic: cancelling while the permission prompt is open releases the stream and stays idle", async () => {
    let open!: () => void;
    const gate = new Promise<void>((res) => (open = res));
    const r = rig({ gate });
    const starting = r.dictation.start();
    await new Promise((x) => setTimeout(x, 5));
    const wasStarting = r.dictation.starting;
    r.dictation.abort();
    open();
    await starting;
    await new Promise((x) => setTimeout(x, 10));
    return wasStarting && !r.dictation.active && r.tracks.stopped === 1 && !r.states.includes("listening") && r.errors.length === 0;
  });
  test("fix mic: a second start while the first is waiting for permission does not open two streams", async () => {
    let open!: () => void;
    const gate = new Promise<void>((res) => (open = res));
    const r = rig({ gate });
    const a = r.dictation.start();
    const b = r.dictation.start();
    open();
    await Promise.all([a, b]);
    r.dictation.abort();
    await new Promise((x) => setTimeout(x, 10));
    return r.tracks.stopped === 1 && r.states.filter((x) => x === "listening").length === 1;
  });
  test("fix mic: a late permission result after cancel and a new session does not disturb the new session", async () => {
    let open!: () => void;
    const gate = new Promise<void>((res) => (open = res));
    const first = rig({ gate });
    const p = first.dictation.start();
    first.dictation.abort();
    const second = rig();
    await second.dictation.start();
    open();
    await p;
    const alive = second.dictation.active && second.tracks.stopped === 0;
    second.dictation.abort();
    return alive && first.tracks.stopped === 1 && !first.dictation.active;
  });
  test("auto mic: silence reports that nothing was heard, and blocked microphone access is explained", async () => {
    const quiet = rig();
    await quiet.dictation.start();
    hush(10);
    quiet.dictation.stop();
    await until(() => quiet.states.includes("idle"));
    const denied = rig({ deny: true });
    await denied.dictation.start();
    return /Nothing was heard/.test(quiet.errors[0]) && quiet.sent.length === 0 && /blocked/.test(denied.errors[0]) && denied.states.length === 0 && !denied.dictation.active;
  });
  test("auto mic: discarding while recording or transcribing never inserts text and releases the microphone", async () => {
    let release: (v: string) => void = () => {};
    const r = rig({ transcribe: () => new Promise<string>((res) => (release = res)) });
    await r.dictation.start();
    talk(10);
    hush(6);
    await until(() => r.sent.length === 1);
    r.dictation.abort();
    release("late words");
    await new Promise((x) => setTimeout(x, 20));
    return r.texts.length === 0 && r.tracks.stopped === 1 && r.states[r.states.length - 1] === "idle" && !r.dictation.active;
  });
  test("auto mic: a browser without audio capture reports that instead of starting", () => {
    const d = (createCloudDictation as any)({ transcribe: async () => "", win: { navigator: {} } });
    return d.supported === false && /not supported/.test(d.reason as string);
  });
}
