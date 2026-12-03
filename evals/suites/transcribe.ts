import { createTranscriber, isWav, textFromResponse, TranscribeError } from "../../src/transcribe.js";
import { wavFromPcm } from "../../src/speech.js";
import { createCloudDictation, encodeWav } from "../../public/js/cloud-dictation.js";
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

class FakeRecorder {
  static last: FakeRecorder;
  state = "inactive";
  mimeType = "audio/webm";
  ondataavailable: ((e: any) => void) | null = null;
  onstop: (() => void) | null = null;
  constructor(public stream: any) {
    FakeRecorder.last = this;
  }
  start() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    this.ondataavailable?.({ data: { size: 4 } });
    this.onstop?.();
  }
}

function rig(options: { transcribe?: (b: any) => Promise<string>; deny?: boolean } = {}) {
  const tracks = { stopped: 0 };
  const win: any = {
    MediaRecorder: FakeRecorder,
    Blob: class {
      constructor(public parts: any[], public opts: any) {}
    },
    isSecureContext: true,
    navigator: {
      mediaDevices: {
        getUserMedia: async () => {
          if (options.deny) throw Object.assign(new Error("no"), { name: "NotAllowedError" });
          return { getTracks: () => [{ stop: () => tracks.stopped++ }] };
        },
      },
    },
  };
  const states: string[] = [];
  const texts: string[] = [];
  const errors: string[] = [];
  const dictation = createCloudDictation({
    transcribe: options.transcribe ?? (async () => "నమస్కారం"),
    toWav: (async (blob: any) => ({ wav: true, blob })) as any,
    onText: (t: string) => texts.push(t),
    onState: (s: string) => states.push(s),
    onError: (m: string) => errors.push(m),
    win,
  });
  return { dictation, states, texts, errors, tracks };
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
  test("auto mic: recording starts, stopping sends the audio for transcription, and the text arrives once", async () => {
    const r = rig();
    await r.dictation.start();
    const listening = r.dictation.active && r.states[0] === "listening";
    r.dictation.stop();
    await until(() => r.states.includes("idle"));
    return listening && r.states.join() === "listening,working,idle" && r.texts.join() === "నమస్కారం" && r.tracks.stopped === 1 && r.errors.length === 0;
  });
  test("auto mic: a transcription failure shows the reason and returns to idle without inserting text", async () => {
    const r = rig({ transcribe: async () => {
      throw new Error("The transcription service is busy. Try again in a moment.");
    } });
    await r.dictation.start();
    r.dictation.stop();
    await until(() => r.states.includes("idle"));
    return r.texts.length === 0 && r.errors[0] === "The transcription service is busy. Try again in a moment." && r.states[r.states.length - 1] === "idle";
  });
  test("auto mic: silence is reported, and blocked microphone access is explained", async () => {
    const quiet = rig({ transcribe: async () => "" });
    await quiet.dictation.start();
    quiet.dictation.stop();
    await until(() => quiet.states.includes("idle"));
    const denied = rig({ deny: true });
    await denied.dictation.start();
    return /Nothing was heard/.test(quiet.errors[0]) && /blocked/.test(denied.errors[0]) && denied.states.length === 0 && !denied.dictation.active;
  });
  test("auto mic: discarding while recording or transcribing never inserts text and releases the microphone", async () => {
    const a = rig();
    await a.dictation.start();
    a.dictation.abort();
    await until(() => a.states.includes("idle"));
    let release: (v: string) => void = () => {};
    const b = rig({ transcribe: () => new Promise<string>((res) => (release = res)) });
    await b.dictation.start();
    b.dictation.stop();
    await until(() => b.states.includes("working"));
    b.dictation.abort();
    release("late words");
    await new Promise((r) => setTimeout(r, 20));
    return a.texts.length === 0 && a.tracks.stopped === 1 && b.texts.length === 0 && b.states[b.states.length - 1] === "idle";
  });
  test("auto mic: a browser without recording support reports that instead of starting", () => {
    const d = (createCloudDictation as any)({ transcribe: async () => "", win: { navigator: {} } });
    return d.supported === false && /not supported/.test(d.reason as string);
  });
}
