export const PASTE_MIN_CHARS = 800;
export const PASTE_MIN_LINES = 10;

export function lineCount(text) {
  return String(text).split(/\r\n|\r|\n/).length;
}

export function shouldAttach(text) {
  const value = String(text ?? "");
  if (!value.trim()) return false;
  return value.length >= PASTE_MIN_CHARS || lineCount(value) >= PASTE_MIN_LINES;
}

export function describe(text) {
  const value = String(text ?? "");
  const first = value.split(/\r\n|\r|\n/).find((line) => line.trim()) || "";
  const preview = first.trim().replace(/\s+/g, " ");
  const lines = lineCount(value);
  return {
    chars: value.length,
    lines,
    preview: preview.length > 90 ? `${preview.slice(0, 90)}…` : preview,
    meta: `${value.length.toLocaleString("en-US")} characters · ${lines.toLocaleString("en-US")} ${lines === 1 ? "line" : "lines"}`,
  };
}

export function checkAdd(existing, text, limits) {
  if (existing.length >= limits.attachmentCount) {
    return `You can attach up to ${limits.attachmentCount} pasted texts per message.`;
  }
  const total = existing.reduce((sum, item) => sum + item.length, 0) + text.length;
  if (total > limits.attachmentChars) {
    return `That would make ${total.toLocaleString("en-US")} characters of attached text; the limit is ${limits.attachmentChars.toLocaleString("en-US")}. Nothing was cut. Paste a shorter part or split it across messages.`;
  }
  return null;
}

export function appendTranscript(base, transcript) {
  const add = String(transcript ?? "").trim();
  if (!add) return base;
  if (!base || /\s$/.test(base)) return base + add;
  return `${base} ${add}`;
}

export function joinPieces(pieces) {
  let out = "";
  for (const piece of pieces) {
    const value = String(piece ?? "");
    if (!value.trim()) continue;
    if (out && !/\s$/.test(out) && !/^\s/.test(value)) out += " ";
    out += value;
  }
  return out.trim();
}
