export class TranscribeError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export const transcribeMaxBytes = 10 * 1024 * 1024;

const instruction =
  "Transcribe this audio exactly as spoken. Keep every language in its own native script: Telugu in Telugu script, Hindi in Devanagari, English in Latin letters. Do not translate and do not transliterate. Output only the transcript, with no commentary. If there is no speech, output nothing.";

export type TranscribeOptions = {
  apiKey: string | undefined;
  model: string;
  fallbackModel?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  perMinute?: number;
  now?: () => number;
};

export function isWav(bytes: Buffer) {
  return bytes.length > 44 && bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WAVE";
}

export function textFromResponse(data: unknown) {
  const parts = (data as any)?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) throw new TranscribeError("The transcription service returned nothing.", 502);
  return parts
    .map((p: any) => (typeof p?.text === "string" ? p.text : ""))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

export function upstreamMessage(body: string) {
  try {
    const message = JSON.parse(body)?.error?.message;
    if (typeof message === "string") return message.replace(/\s+/g, " ").slice(0, 200);
  } catch {}
  return body.replace(/\s+/g, " ").slice(0, 200);
}

export function createTranscriber(options: TranscribeOptions) {
  const stamps: number[] = [];
  const now = options.now ?? Date.now;
  const limit = options.perMinute ?? 12;
  let quick = true;
  let model = options.model;
  let usedFallback = false;

  async function call(doFetch: typeof fetch, audio: Buffer, name: string, withQuick: boolean) {
    return doFetch(`https://generativelanguage.googleapis.com/v1beta/models/${name}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": options.apiKey as string },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: instruction }, { inlineData: { mimeType: "audio/wav", data: audio.toString("base64") } }] }],
        generationConfig: { temperature: 0, ...(withQuick ? { thinkingConfig: { thinkingLevel: "minimal" } } : {}) },
      }),
      signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
    });
  }

  return {
    async transcribe(audio: Buffer) {
      if (!options.apiKey) throw new TranscribeError("Transcription needs the Gemini key.", 503);
      if (!isWav(audio)) throw new TranscribeError("Send the recording as WAV audio.", 415);
      if (audio.length > transcribeMaxBytes) throw new TranscribeError("That recording is too long.", 413);
      while (stamps.length && now() - stamps[0] > 60_000) stamps.shift();
      if (stamps.length >= limit) throw new TranscribeError("Too many recordings. Wait a few seconds.", 429);
      stamps.push(now());
      const doFetch = options.fetchImpl ?? fetch;
      const attempts: Array<{ name: string; quick: boolean }> = [];
      if (quick) attempts.push({ name: model, quick: true });
      attempts.push({ name: model, quick: false });
      if (!usedFallback && options.fallbackModel && options.fallbackModel !== model) attempts.push({ name: options.fallbackModel, quick: false });

      let response: Response | null = null;
      let lastBody = "";
      for (const attempt of attempts) {
        try {
          response = await call(doFetch, audio, attempt.name, attempt.quick);
        } catch {
          throw new TranscribeError("The transcription service could not be reached.", 502);
        }
        if (response.ok) {
          if (attempt.name !== model) {
            model = attempt.name;
            usedFallback = true;
            console.log(`transcribe: now using ${model}`);
          }
          if (!attempt.quick) quick = false;
          break;
        }
        lastBody = String((await Promise.resolve(response.text?.()).catch(() => "")) ?? "");
        console.error(`transcribe upstream ${response.status} (${attempt.name}${attempt.quick ? ", minimal thinking" : ""}): ${lastBody.replace(/\s+/g, " ").slice(0, 240)}`);
        if (![400, 403, 404].includes(response.status)) break;
      }
      if (!response || !response.ok) {
        const status = response?.status ?? 502;
        if (status === 429) throw new TranscribeError("The transcription service is busy. Try again in a moment.", 429);
        const detail = upstreamMessage(lastBody);
        throw new TranscribeError(`The transcription service refused the request (${status}${detail ? `: ${detail}` : ""}).`, 502);
      }
      const data = await response.json().catch(() => null);
      const text = textFromResponse(data);
      if (!text) console.error(`transcribe returned no text (${model}): ${JSON.stringify(data).slice(0, 400)}`);
      return text;
    },
  };
}

export type GroqTranscribeOptions = {
  apiKey: string | undefined;
  model: string;
  fallbackModel?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  perMinute?: number;
  now?: () => number;
};

const supported: Record<string, "en" | "hi" | "te"> = { english: "en", hindi: "hi", telugu: "te", en: "en", hi: "hi", te: "te" };
const scriptOf = { en: /[A-Za-z]/g, hi: /[\u0900-\u097F]/g, te: /[\u0C00-\u0C7F]/g };

export function scriptShare(text: string, code: "en" | "hi" | "te") {
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  if (!letters) return 0;
  return (text.match(scriptOf[code])?.length ?? 0) / letters;
}

export function meanLogprob(data: any) {
  const values = Array.isArray(data?.segments) ? data.segments.map((seg: any) => Number(seg?.avg_logprob)).filter((v: number) => Number.isFinite(v)) : [];
  return values.length ? values.reduce((a: number, b: number) => a + b, 0) / values.length : -5;
}

export function createGroqTranscriber(options: GroqTranscribeOptions) {
  const stamps: number[] = [];
  const now = options.now ?? Date.now;
  const limit = options.perMinute ?? 20;
  let model = options.model;
  let fallback = options.fallbackModel;
  let switched = false;

  async function call(doFetch: typeof fetch, audio: Buffer, name: string, language?: string) {
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(audio)], { type: "audio/wav" }), "speech.wav");
    form.append("model", name);
    form.append("temperature", "0");
    form.append("response_format", "verbose_json");
    if (language) form.append("language", language);
    return doFetch("https://api.groq.com/openai/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: `Bearer ${options.apiKey}` },
      body: form,
      signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
    });
  }

  async function forced(doFetch: typeof fetch, audio: Buffer, name: string, code: "en" | "hi" | "te") {
    try {
      const response = await call(doFetch, audio, name, code);
      if (!response.ok) return null;
      const data: any = await response.json();
      const text = typeof data?.text === "string" ? data.text.replace(/\s+/g, " ").trim() : "";
      return text ? { code, text, score: meanLogprob(data), share: scriptShare(text, code) } : null;
    } catch {
      return null;
    }
  }

  return {
    setModels(primary: string, backup?: string) {
      model = primary;
      fallback = backup;
      switched = false;
    },
    async transcribe(audio: Buffer) {
      if (!options.apiKey) throw new TranscribeError("Transcription needs the Groq key.", 503);
      if (!isWav(audio)) throw new TranscribeError("Send the recording as WAV audio.", 415);
      if (audio.length > transcribeMaxBytes) throw new TranscribeError("That recording is too long.", 413);
      while (stamps.length && now() - stamps[0] > 60_000) stamps.shift();
      if (stamps.length >= limit) throw new TranscribeError("Too many recordings. Wait a few seconds.", 429);
      stamps.push(now());
      const doFetch = options.fetchImpl ?? fetch;
      const names = [model];
      if (!switched && fallback && fallback !== model) names.push(fallback);

      let response: Response | null = null;
      let lastBody = "";
      for (const name of names) {
        try {
          response = await call(doFetch, audio, name);
        } catch {
          throw new TranscribeError("The transcription service could not be reached.", 502);
        }
        if (response.ok) {
          if (name !== model) {
            model = name;
            switched = true;
            console.log(`transcribe: now using ${model}`);
          }
          break;
        }
        lastBody = String((await Promise.resolve(response.text?.()).catch(() => "")) ?? "");
        console.error(`transcribe upstream ${response.status} (${name}): ${lastBody.replace(/\s+/g, " ").slice(0, 240)}`);
        if (![400, 403, 404].includes(response.status)) break;
      }
      if (!response || !response.ok) {
        const status = response?.status ?? 502;
        if (status === 429) throw new TranscribeError("The transcription service is busy. Try again in a moment.", 429);
        const detail = upstreamMessage(lastBody);
        throw new TranscribeError(`The transcription service refused the request (${status}${detail ? `: ${detail}` : ""}).`, 502);
      }
      const data: any = await response.json().catch(() => null);
      if (typeof data?.text !== "string") throw new TranscribeError("The transcription service returned nothing.", 502);
      const text = data.text.replace(/\s+/g, " ").trim();
      if (!text) return text;
      const detected = typeof data.language === "string" ? supported[data.language.toLowerCase()] : undefined;
      if (data.language === undefined || (detected && scriptShare(text, detected) >= 0.5)) return text;

      const tries = await Promise.all((["te", "hi", "en"] as const).map((code) => forced(doFetch, audio, model, code)));
      const good = tries.filter((t): t is NonNullable<typeof t> => !!t && t.share >= 0.5);
      if (!good.length) return text;
      good.sort((a, b) => b.score - a.score);
      console.log(`transcribe: heard "${data.language}", re-read as ${good[0].code}`);
      return good[0].text;
    },
  };
}
