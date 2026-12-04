import { createHash } from "node:crypto";

export class SpeechError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export type SpeechOptions = {
  apiKey: string | undefined;
  model: string;
  voice: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  synthesizeImpl?: (text: string) => Promise<Buffer>;
};

export const speechMaxChars = 600;

export type SpeechShape = "voice" | "prebuilt";

export function speechShapeFor(model: string): SpeechShape | null {
  if (!/tts/i.test(model)) return null;
  const version = /gemini-(\d+)\.(\d+)/i.exec(model);
  if (!version) return "voice";
  const major = Number(version[1]);
  const minor = Number(version[2]);
  return major > 3 || (major === 3 && minor >= 8) ? "voice" : "prebuilt";
}

export function validateSpeechModel(model: string) {
  if (speechShapeFor(model)) return { ok: true as const, message: `Speech model ${model} accepted.` };
  return { ok: false as const, message: `TTS_MODEL "${model}" does not look like a Gemini speech model (its name should contain "tts", for example gemini-3.8-flash-tts). Natural voice is turned off; Telugu is read by the device voice.` };
}

export function speechConfigFor(voice: string, shape: SpeechShape) {
  return shape === "voice" ? { voiceConfig: { voice } } : { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } };
}

const learnedShape = new Map<string, SpeechShape>();

export function wavFromPcm(pcm: Buffer, sampleRate = 24000, channels = 1, bits = 16) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE((sampleRate * channels * bits) / 8, 28);
  header.writeUInt16LE((channels * bits) / 8, 32);
  header.writeUInt16LE(bits, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

export function audioFromResponse(data: unknown) {
  const part = (data as any)?.candidates?.[0]?.content?.parts?.find((p: any) => p?.inlineData?.data);
  if (!part) throw new SpeechError("The speech service returned no audio.", 502);
  const bytes = Buffer.from(part.inlineData.data as string, "base64");
  const mime = String(part.inlineData.mimeType ?? "");
  if (/wav/i.test(mime) || bytes.subarray(0, 4).toString("ascii") === "RIFF") return bytes;
  const rate = Number(/rate=(\d+)/i.exec(mime)?.[1] ?? 24000);
  return wavFromPcm(bytes, rate);
}

export async function synthesize(text: string, options: SpeechOptions) {
  if (!options.apiKey) throw new SpeechError("Natural voice needs the Gemini key.", 503);
  const guessed = speechShapeFor(options.model);
  if (!guessed) throw new SpeechError(validateSpeechModel(options.model).message, 503);
  const doFetch = options.fetchImpl ?? fetch;
  const first = learnedShape.get(options.model) ?? guessed;
  const order: SpeechShape[] = [first, first === "voice" ? "prebuilt" : "voice"];

  let response: Response | null = null;
  let body = "";
  for (let attempt = 0; attempt < order.length; attempt++) {
    try {
      response = await doFetch(`https://generativelanguage.googleapis.com/v1beta/models/${options.model}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": options.apiKey },
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text }] }],
          generationConfig: { responseModalities: ["AUDIO"], speechConfig: speechConfigFor(options.voice, order[attempt]) },
        }),
        signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
      });
    } catch {
      throw new SpeechError("The speech service could not be reached.", 502);
    }
    if (response.ok) {
      learnedShape.set(options.model, order[attempt]);
      break;
    }
    body = String((await Promise.resolve(response.text?.()).catch(() => "")) ?? "");
    console.error(`speak upstream ${response.status} (${options.model}, ${order[attempt]} voice settings): ${body.replace(/\s+/g, " ").slice(0, 240)}`);
    const settingsProblem = response.status === 400 && /voice|speech_?config|unknown name|invalid json payload/i.test(body);
    if (!settingsProblem || attempt === order.length - 1) break;
  }
  if (!response || !response.ok) {
    const status = response?.status ?? 502;
    if (status === 429) throw new SpeechError("The speech service is busy. Try again in a moment.", 429);
    if (status === 400 && /voice/i.test(body)) throw new SpeechError(`The speech service did not accept the voice "${options.voice}" for ${options.model}. Check TTS_VOICE and TTS_MODEL.`, 502);
    if (status === 404) throw new SpeechError(`The speech model ${options.model} was not found. Check TTS_MODEL.`, 502);
    throw new SpeechError("The speech service refused the request.", 502);
  }
  return audioFromResponse(await response.json().catch(() => null));
}

export function createSpeechService(options: SpeechOptions & { cacheEntries?: number; perMinute?: number; now?: () => number }) {
  const cache = new Map<string, Buffer>();
  const stamps: number[] = [];
  const now = options.now ?? Date.now;
  const limit = options.perMinute ?? 20;
  const max = options.cacheEntries ?? 40;
  return {
    async speak(text: string) {
      const clean = text.trim();
      if (!clean) throw new SpeechError("Nothing to read.", 400);
      if (clean.length > speechMaxChars) throw new SpeechError(`Send at most ${speechMaxChars} characters at a time.`, 413);
      const key = createHash("sha256").update(`${options.model}|${options.voice}|${clean}`).digest("hex");
      const hit = cache.get(key);
      if (hit) {
        cache.delete(key);
        cache.set(key, hit);
        return { audio: hit, cached: true };
      }
      while (stamps.length && now() - stamps[0] > 60_000) stamps.shift();
      if (stamps.length >= limit) throw new SpeechError("Too many voice requests. Wait a few seconds.", 429);
      stamps.push(now());
      const audio = options.synthesizeImpl ? await options.synthesizeImpl(clean) : await synthesize(clean, options);
      cache.set(key, audio);
      while (cache.size > max) cache.delete(cache.keys().next().value as string);
      return { audio, cached: false };
    },
  };
}
