const novelty = /^(albert|bad news|bahh|bells|boing|bubbles|cellos|deranged|good news|hysterical|jester|organ|superstar|trinoids|whisper|wobble|zarvox|fred|junior|kathy|ralph|princess)\b/i;
const natural = /natural|neural|premium|enhanced|siri|studio/i;
const known = /google|samantha|ava\b|allison|daniel|karen|moira|serena|aria|jenny|guy\b/i;

export function speakable(markdown) {
  let text = String(markdown ?? "");
  text = text.replace(/```[\s\S]*?```/g, " ");
  text = text.replace(/!\[[^\]]*\]\([^)]*\)/g, "");
  text = text.replace(/\[#?\d+(?:\s*,\s*#?\d+)*\]/g, "");
  text = text.replace(/\[([^\]]+)\]\((?:https?:\/\/|mailto:)[^)\s]*\)/g, "$1");
  text = text.replace(/\(\s*(?:https?:\/\/|www\.)[^\s)]*\s*\)/g, "");
  text = text.replace(/(?:https?:\/\/|www\.)[^\s)]+/g, "");
  const lines = text.split("\n").map((raw) => {
    let line = raw.trim();
    line = line.replace(/^#{1,6}\s+/, "");
    line = line.replace(/^>\s?/, "");
    line = line.replace(/^(?:[*+•-]|\d+[.)])\s+/, "");
    line = line.replace(/^[-*_]{3,}$/, "");
    line = line.replace(/\*\*([^*]+)\*\*/g, "$1").replace(/__([^_]+)__/g, "$1");
    line = line.replace(/(^|[\s(])\*([^*\s][^*]*)\*(?=[\s).,;:!?]|$)/g, "$1$2");
    line = line.replace(/`([^`]*)`/g, "$1");
    line = line.replace(/[*#`~|]+/g, " ");
    line = line.replace(/\s+/g, " ").trim();
    if (line && !/[.!?:;।॥？！。]$/.test(line)) line += ".";
    return line;
  });
  return lines
    .filter(Boolean)
    .join(" ")
    .replace(/\s+([.,;:!?])/g, "$1")
    .replace(/\(\s*\)/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

export function chunkForSpeech(text, max = 200, keyOf = null) {
  const sentences = String(text ?? "")
    .split(/(?<=[.!?।॥？！。])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const pieces = [];
  for (const sentence of sentences) {
    if (sentence.length <= max) {
      pieces.push(sentence);
      continue;
    }
    let rest = sentence;
    while (rest.length > max) {
      let cut = Math.max(rest.lastIndexOf(", ", max), rest.lastIndexOf("; ", max), rest.lastIndexOf(" ", max));
      if (cut < max / 2) cut = max;
      pieces.push(rest.slice(0, cut + 1).trim());
      rest = rest.slice(cut + 1).trim();
    }
    if (rest) pieces.push(rest);
  }
  const chunks = [];
  for (const piece of pieces) {
    const last = chunks[chunks.length - 1];
    const sameKind = !keyOf || keyOf(last ?? "") === null || keyOf(piece) === null || keyOf(last ?? "") === keyOf(piece);
    if (last && sameKind && last.length + piece.length + 1 <= max) chunks[chunks.length - 1] = `${last} ${piece}`;
    else chunks.push(piece);
  }
  return chunks;
}

export function pickVoice(voices, lang) {
  const wanted = String(lang || "en-US").toLowerCase();
  const primary = wanted.split("-")[0];
  let best = null;
  let bestScore = -Infinity;
  for (const voice of voices || []) {
    const voiceLang = String(voice.lang || "").toLowerCase().replace("_", "-");
    let score = 0;
    if (voiceLang === wanted) score += 50;
    else if (voiceLang.split("-")[0] === primary) score += 30;
    else score -= 100;
    if (novelty.test(voice.name)) score -= 100;
    if (natural.test(voice.name)) score += 25;
    else if (known.test(voice.name)) score += 10;
    if (voice.default) score += 3;
    if (score > bestScore) {
      best = voice;
      bestScore = score;
    }
  }
  return bestScore > -50 ? best : null;
}
