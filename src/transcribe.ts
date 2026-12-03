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

export function createTranscriber(options: TranscribeOptions) {
  const stamps: number[] = [];
  const now = options.now ?? Date.now;
  const limit = options.perMinute ?? 12;
  return {
    async transcribe(audio: Buffer) {
      if (!options.apiKey) throw new TranscribeError("Transcription needs the Gemini key.", 503);
      if (!isWav(audio)) throw new TranscribeError("Send the recording as WAV audio.", 415);
      if (audio.length > transcribeMaxBytes) throw new TranscribeError("That recording is too long.", 413);
      while (stamps.length && now() - stamps[0] > 60_000) stamps.shift();
      if (stamps.length >= limit) throw new TranscribeError("Too many recordings. Wait a few seconds.", 429);
      stamps.push(now());
      const doFetch = options.fetchImpl ?? fetch;
      let response: Response;
      try {
        response = await doFetch(`https://generativelanguage.googleapis.com/v1beta/models/${options.model}:generateContent`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": options.apiKey },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: instruction }, { inlineData: { mimeType: "audio/wav", data: audio.toString("base64") } }] }],
            generationConfig: { temperature: 0 },
          }),
          signal: AbortSignal.timeout(options.timeoutMs ?? 30_000),
        });
      } catch {
        throw new TranscribeError("The transcription service could not be reached.", 502);
      }
      if (!response.ok) throw new TranscribeError(response.status === 429 ? "The transcription service is busy. Try again in a moment." : "The transcription service refused the request.", response.status === 429 ? 429 : 502);
      return textFromResponse(await response.json().catch(() => null));
    },
  };
}
