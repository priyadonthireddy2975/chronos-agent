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
};

export const speechMaxChars = 600;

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
  const doFetch = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await doFetch(`https://generativelanguage.googleapis.com/v1beta/models/${options.model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": options.apiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text }] }],
        generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { voice: options.voice } } },
      }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
    });
  } catch {
    throw new SpeechError("The speech service could not be reached.", 502);
  }
  if (!response.ok) {
    const body = String((await Promise.resolve(response.text?.()).catch(() => "")) ?? "");
    console.error(`speak upstream ${response.status} (${options.model}): ${body.replace(/\s+/g, " ").slice(0, 240)}`);
  }
  if (!response.ok) throw new SpeechError(response.status === 429 ? "The speech service is busy. Try again in a moment." : "The speech service refused the request.", response.status === 429 ? 429 : 502);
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
      const audio = await synthesize(clean, options);
      cache.set(key, audio);
      while (cache.size > max) cache.delete(cache.keys().next().value as string);
      return { audio, cached: false };
    },
  };
}
