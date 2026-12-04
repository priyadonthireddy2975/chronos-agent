import { ExtractError, tidy } from "./extract.js";

export const imageMaxBytes = Number(process.env.IMAGE_MAX_BYTES ?? 10 * 1024 * 1024);
export const imageTypes = new Set(["image/png", "image/jpeg", "image/webp", "image/heic", "image/heif"]);
export const scannedPdfMaxBytes = 14 * 1024 * 1024;

export type OcrOptions = { apiKey: string | undefined; model: string; timeoutMs?: number; fetchImpl?: typeof fetch };

const prompt =
  "Read this image or document and write out all the text in it exactly as written, in its original language and script (English, Hindi or Telugu). Keep the reading order, line breaks, and the rows and columns of any table or form (use ' | ' between columns, and 'label: value' for form fields). Include handwritten text. Do not translate, summarise or add anything. If the image contains no readable text, reply with exactly NO_TEXT.";

export async function imageToText(data: Uint8Array, mime: string, options: OcrOptions) {
  if (!options.apiKey) throw new ExtractError("Reading photos needs the Gemini key in .env.", 503);
  if (!imageTypes.has(mime) && mime !== "application/pdf") throw new ExtractError("Use a PNG, JPEG, WebP or HEIC image.", 415);
  if (mime === "application/pdf" && data.length > scannedPdfMaxBytes) throw new ExtractError("This scanned PDF is too large to read (14 MB at most). Split it or use fewer pages.", 413);
  if (data.length < 100) throw new ExtractError("That image is empty or damaged.", 422);
  const doFetch = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await doFetch(`https://generativelanguage.googleapis.com/v1beta/models/${options.model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": options.apiKey },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }, { inlineData: { mimeType: mime, data: Buffer.from(data).toString("base64") } }] }],
        generationConfig: { temperature: 0 },
      }),
      signal: AbortSignal.timeout(options.timeoutMs ?? (mime === "application/pdf" ? 110_000 : 40_000)),
    });
  } catch {
    throw new ExtractError("Could not reach the AI service to read the photo. Try again.", 502);
  }
  if (!response.ok) {
    const body = String((await Promise.resolve(response.text?.()).catch(() => "")) ?? "");
    console.error(`ocr upstream ${response.status} (${options.model}): ${body.replace(/\s+/g, " ").slice(0, 240)}`);
    if (response.status === 429) throw new ExtractError("The AI service is busy. Try again in a moment.", 429);
    if (response.status === 401 || response.status === 403) throw new ExtractError("The AI service rejected its API key.", 502);
    if (response.status === 404) throw new ExtractError(`The model ${options.model} was not found. Check OCR_MODEL or GEMINI_MODEL.`, 502);
    throw new ExtractError("The AI service could not read this photo.", 502);
  }
  const json: any = await response.json().catch(() => null);
  if (json?.promptFeedback?.blockReason) throw new ExtractError("The AI service declined to read this image.", 422);
  const parts: any[] = json?.candidates?.[0]?.content?.parts ?? [];
  const text = tidy(parts.map((part) => (typeof part?.text === "string" ? part.text : "")).join(""));
  const cut = json?.candidates?.[0]?.finishReason === "MAX_TOKENS";
  if (!text || /^NO_TEXT\.?$/i.test(text)) throw new ExtractError("No readable text was found in this file. Try a sharper, well-lit photo, or type the text.", 422);
  return { text: cut ? `${text}\n\n[The rest of this long document was cut off.]` : text };
}
