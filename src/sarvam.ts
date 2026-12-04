import { SpeechError } from "./speech.js";
import { dominantScript } from "./text.js";

export type SarvamOptions = {
  apiKey: string | undefined;
  model: string;
  speaker: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
};

export function sarvamLanguage(text: string) {
  const script = dominantScript(text);
  return script === "telugu" ? "te-IN" : script === "devanagari" ? "hi-IN" : "en-IN";
}

const learnedField = new Map<string, "target_language_code" | "language_code">();

export async function sarvamSynthesize(text: string, options: SarvamOptions) {
  if (!options.apiKey) throw new SpeechError("Sarvam voice needs SARVAM_API_KEY.", 503);
  const doFetch = options.fetchImpl ?? fetch;
  const language = sarvamLanguage(text);
  const first = learnedField.get(options.model) ?? "target_language_code";
  const order = [first, first === "language_code" ? "target_language_code" : "language_code"] as const;
  let response: Response | null = null;
  let detail = "";
  for (let attempt = 0; attempt < order.length; attempt++) {
    try {
      response = await doFetch("https://api.sarvam.ai/text-to-speech", {
        method: "POST",
        headers: { "Content-Type": "application/json", "api-subscription-key": options.apiKey },
        body: JSON.stringify({ text, [order[attempt]]: language, speaker: options.speaker, model: options.model }),
        signal: AbortSignal.timeout(options.timeoutMs ?? 20_000),
      });
    } catch {
      throw new SpeechError("The Sarvam voice service could not be reached.", 502);
    }
    if (response.ok) {
      learnedField.set(options.model, order[attempt]);
      break;
    }
    detail = String((await Promise.resolve(response.text?.()).catch(() => "")) ?? "");
    console.error(`sarvam ${response.status} (${options.model}, ${options.speaker}): ${detail.replace(/\s+/g, " ").slice(0, 240)}`);
    const fieldProblem = (response.status === 400 || response.status === 422) && /language_code|extra|unexpected|not permitted|field required/i.test(detail);
    if (!fieldProblem || attempt === order.length - 1) break;
  }
  if (!response || !response.ok) {
    const status = response?.status ?? 502;
    if (status === 401 || status === 403) throw new SpeechError("Sarvam rejected the API key. Check SARVAM_API_KEY in .env.", 502);
    if (status === 402) throw new SpeechError("The Sarvam account has no credits left.", 502);
    if (status === 429) throw new SpeechError("The voice service is busy. Try again in a moment.", 429);
    if (status === 400 || status === 422) throw new SpeechError(`Sarvam did not accept the voice "${options.speaker}" or model "${options.model}". Check SARVAM_SPEAKER and SARVAM_TTS_MODEL.`, 502);
    throw new SpeechError("The Sarvam voice service refused the request.", 502);
  }
  const data: any = await response.json().catch(() => null);
  const audio = Array.isArray(data?.audios) ? data.audios[0] : null;
  if (typeof audio !== "string" || !audio) throw new SpeechError("The Sarvam voice service returned no audio.", 502);
  return Buffer.from(audio, "base64");
}
