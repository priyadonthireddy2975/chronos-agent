import { extractText, getDocumentProxy } from "unpdf";

export const pdfMaxBytes = Number(process.env.PDF_MAX_BYTES ?? 15 * 1024 * 1024);

export class ExtractError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly reason?: "no-text",
  ) {
    super(message);
  }
}

export function tidy(text: string) {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export async function pdfToText(data: Uint8Array) {
  if (data.length < 5 || String.fromCharCode(...data.slice(0, 5)) !== "%PDF-") throw new ExtractError("That file is not a PDF.", 415);
  let result;
  try {
    const pdf = await getDocumentProxy(data);
    result = await extractText(pdf, { mergePages: true });
  } catch {
    throw new ExtractError("That PDF could not be read. It may be damaged or password protected.", 422);
  }
  const text = tidy(result.text);
  if (text.length < 20) throw new ExtractError("This PDF has no selectable text. It may be a scan; paste the text instead.", 422, "no-text");
  return { text, pages: result.totalPages };
}
