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
