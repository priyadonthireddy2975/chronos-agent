import { chunksOfAttachments, conversationAttachments, searchAttachmentChunks, type ChunkRow } from "./memory/db.js";
import { neutralizeMarkers } from "./safety.js";

export type AttachmentContext = { text: string; used: number; parts: number; documents: number; truncated: boolean };

type Input = {
  userId: string;
  conversationId: string;
  message: string;
  currentTurnId: number;
  budgetChars: number;
};

const recentTurnWindow = 12;

function render(chunks: ChunkRow[], totals: Map<number, number>) {
  return chunks.map((chunk) => {
    const total = totals.get(chunk.attachment_id) ?? 1;
    const safe = neutralizeMarkers(chunk.text).replace(/<\/?attachment[^>]*>/gi, " ");
    return `<attachment turn="${chunk.turn_id}" document="${chunk.idx}" part="${chunk.seq + 1}/${total}" characters="${chunk.chars}">\n${safe}\n</attachment>`;
  });
}

export function buildAttachmentContext(input: Input): AttachmentContext {
  const empty = { text: "", used: 0, parts: 0, documents: 0, truncated: false };
  const docs = conversationAttachments(input.userId, input.conversationId);
  if (!docs.length || input.budgetChars <= 0) return empty;

  const all = chunksOfAttachments(docs.map((doc) => doc.id));
  const totals = new Map<number, number>();
  for (const chunk of all) totals.set(chunk.attachment_id, (totals.get(chunk.attachment_id) ?? 0) + 1);

  const picked = new Map<number, ChunkRow>();
  let used = 0;
  const take = (chunk: ChunkRow, limit: number) => {
    if (picked.has(chunk.id)) return false;
    if (used + chunk.text.length > limit) return false;
    picked.set(chunk.id, chunk);
    used += chunk.text.length;
    return true;
  };

  const current = all.filter((chunk) => chunk.turn_id === input.currentTurnId);
  const earlier = all.filter((chunk) => chunk.turn_id !== input.currentTurnId);
  const currentChars = current.reduce((sum, chunk) => sum + chunk.text.length, 0);

  if (currentChars <= input.budgetChars) {
    for (const chunk of current) take(chunk, input.budgetChars);
  } else if (current.length) {
    const ranked = searchAttachmentChunks(input.userId, input.conversationId, input.message, 40).filter((chunk) => chunk.turn_id === input.currentTurnId);
    const heads = current.filter((chunk) => chunk.seq === 0);
    const limit = Math.floor(input.budgetChars * 0.8);
    for (const chunk of heads) take(chunk, limit);
    for (const chunk of ranked) take(chunk, limit);
    for (const chunk of current) take(chunk, limit);
  }

  if (earlier.length) {
    const room = input.budgetChars - used;
    if (room > 0) {
      const hits = searchAttachmentChunks(input.userId, input.conversationId, input.message, 12).filter((chunk) => chunk.turn_id !== input.currentTurnId);
      if (hits.length) {
        for (const chunk of hits) take(chunk, input.budgetChars);
      } else {
        const newest = Math.max(...earlier.map((chunk) => chunk.turn_id));
        const closeBy = docs.some((doc) => doc.turn_id === newest);
        if (closeBy && room > 0) {
          const limit = used + Math.min(room, Math.floor(input.budgetChars * 0.35));
          for (const chunk of earlier.filter((c) => c.turn_id === newest)) if (!take(chunk, limit)) break;
        }
      }
    }
  }

  const chosen = [...picked.values()].sort((a, b) => a.turn_id - b.turn_id || a.idx - b.idx || a.seq - b.seq);
  const sizeAll = all.reduce((sum, chunk) => sum + chunk.text.length, 0);
  const shownDocs = new Set(chosen.map((chunk) => chunk.attachment_id)).size;
  const truncated = chosen.length < all.length;
  const manifest = `The user has attached ${docs.length} document${docs.length === 1 ? "" : "s"} in this conversation (${sizeAll.toLocaleString("en-US")} characters in total).${truncated ? " Only the parts most relevant to the latest message are shown, so say plainly if the answer needs a part that is not shown." : ""}`;
  return {
    text: chosen.length ? `${manifest}\n${render(chosen, totals).join("\n")}` : `${manifest} None of it matched the latest message, so no part is shown; if the user asks about it, ask them to name a section or keyword.`,
    used,
    parts: chosen.length,
    documents: shownDocs,
    truncated,
  };
}

export { recentTurnWindow };
