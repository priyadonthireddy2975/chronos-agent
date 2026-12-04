const open = '<attachment index="';
const header = /<attachment index="\d+" chars="(\d+)">\n/y;
const close = "\n</attachment>";

export const attachmentLimits = {
  maxCount: Number(process.env.ATTACHMENT_MAX_COUNT ?? 5),
  maxChars: Number(process.env.ATTACHMENT_MAX_CHARS ?? 100_000),
};

export function composeMessage(message: string, attachments: string[]) {
  if (!attachments.length) return message;
  const blocks = attachments.map((text, i) => `${open}${i + 1}" chars="${text.length}">\n${text}${close}`);
  const lead = message.trim() ? `${message}\n\n` : "";
  return lead + blocks.join("\n\n");
}

export function splitMessage(content: string) {
  let pos = 0;
  while (true) {
    const at = content.indexOf(open, pos);
    if (at === -1) return { message: content, attachments: [] as string[] };
    if (at === 0 || content[at - 1] === "\n") {
      const parsed = readBlocks(content, at);
      if (parsed) return { message: content.slice(0, at).replace(/\n+$/, ""), attachments: parsed };
    }
    pos = at + 1;
  }
}

function readBlocks(content: string, start: number) {
  const out: string[] = [];
  let at = start;
  while (true) {
    header.lastIndex = at;
    const match = header.exec(content);
    if (!match) return null;
    const from = at + match[0].length;
    const to = from + Number(match[1]);
    if (content.slice(to, to + close.length) !== close) return null;
    out.push(content.slice(from, to));
    at = to + close.length;
    if (at === content.length) return out;
    if (!content.startsWith("\n\n", at)) return null;
    at += 2;
  }
}

export function checkAttachments(attachments: string[]) {
  if (attachments.length > attachmentLimits.maxCount) {
    return `Too many attachments (limit ${attachmentLimits.maxCount}).`;
  }
  const total = attachments.reduce((sum, text) => sum + text.length, 0);
  if (total > attachmentLimits.maxChars) {
    return `Attachments are ${total.toLocaleString("en-US")} characters; the limit is ${attachmentLimits.maxChars.toLocaleString("en-US")}.`;
  }
  return null;
}

export function attachmentStub(count: number, chars: number, hasMessage: boolean) {
  if (!count) return "";
  const noun = count === 1 ? "document" : "documents";
  return hasMessage ? `[Attached ${count} ${noun}, ${chars.toLocaleString("en-US")} characters in total]` : `[The user attached ${count} ${noun} (${chars.toLocaleString("en-US")} characters in total) without a message]`;
}

export function plainContent(content: string) {
  const { message, attachments } = splitMessage(content);
  if (!attachments.length) return content;
  const chars = attachments.reduce((sum, text) => sum + text.length, 0);
  const stub = attachmentStub(attachments.length, chars, Boolean(message.trim()));
  return message.trim() ? `${message}\n${stub}` : stub;
}

export function titleFrom(raw: string, hasAttachment = false, max = 60) {
  let text = raw;
  const at = text.indexOf(open);
  if (at !== -1 && (at === 0 || text[at - 1] === "\n")) {
    text = text.slice(0, at);
    hasAttachment = true;
  }
  text = text.replace(/\s+/g, " ").trim();
  if (!text) return hasAttachment ? "Attached document" : "Conversation";
  const graphemes = Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text), (part) => part.segment);
  if (graphemes.length <= max) return text;
  const cut = graphemes.slice(0, max - 1).join("");
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.5 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

export function chunkText(text: string, size = 1200) {
  const pieces = text
    .replace(/\r/g, "")
    .split(/\n{2,}|(?<=[.!?।॥])\s+/u)
    .map((piece) => piece.trim())
    .filter(Boolean);
  const chunks: string[] = [];
  let current = "";
  const push = () => {
    if (current) chunks.push(current);
    current = "";
  };
  for (const piece of pieces) {
    if (piece.length > size) {
      push();
      for (let i = 0; i < piece.length; i += size) chunks.push(piece.slice(i, i + size));
      continue;
    }
    if (current && current.length + piece.length + 1 > size) push();
    current = current ? `${current} ${piece}` : piece;
  }
  push();
  return chunks;
}
