import { config } from "../config.js";
import { plainContent } from "../attachments.js";
import {
  claimsForTurns,
  lastOtherConversationTurns,
  loadEmbeddings,
  partnerTurn,
  searchClaims,
  searchTurns,
  turnsById,
  turnsInWindow,
  userTurnsInWindow,
  type ClaimRow,
  type TurnRow,
} from "./db.js";
import { dot, embedText } from "./embed.js";
import { formatLocal, lastTimeCue, memoryCue, resolveDates, type DateWindow } from "../time.js";

export type MemoryPack = {
  text: string;
  turnCount: number;
  claimCount: number;
  claims: ClaimRow[];
  windows: DateWindow[];
  signals: { window: number; lastTime: number; keyword: number; semantic: number };
  tokens: number;
};

type Input = {
  userId: string;
  conversationId: string;
  text: string;
  now: Date;
  timezone: string;
  embedQuery?: (text: string) => Promise<Float32Array>;
  tokenBudget?: number;
  minSimilarity?: number;
};

const rrfK = 60;
const weights = { window: 2, lastTime: 2, keyword: 1, semantic: 1.2, recent: 0.4 };

const tokensOf = (text: string) => Math.ceil(text.length / 4);

function clip(text: string, max: number) {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}...` : flat;
}

async function semanticTurns(input: Input, minSimilarity: number): Promise<TurnRow[]> {
  const embedQuery = input.embedQuery ?? (config.hasGeminiKey ? (t: string) => embedText(t, "query", 2500, 0) : null);
  if (!embedQuery) return [];
  try {
    const stored = loadEmbeddings(input.userId, input.conversationId, config.embeddingModel);
    if (!stored.length) return [];
    const query = await embedQuery(input.text);
    const scored = stored
      .map((e) => ({ id: e.turnId, score: dot(query, e.vector) }))
      .filter((x) => x.score >= minSimilarity)
      .sort((a, b) => b.score - a.score)
      .slice(0, 8);
    const byId = new Map(turnsById(scored.map((s) => s.id)).map((t) => [t.id, t]));
    return scored.map((s) => byId.get(s.id)).filter((t): t is TurnRow => Boolean(t));
  } catch (error) {
    console.error("semantic retrieval skipped:", error instanceof Error ? error.message : error);
    return [];
  }
}

export async function buildMemoryPack(input: Input): Promise<MemoryPack> {
  const { userId, conversationId, text, now, timezone } = input;
  const budget = input.tokenBudget ?? config.memoryTokenBudget;
  const minSimilarity = input.minSimilarity ?? config.minSimilarity;
  const cue = memoryCue.test(text);
  const windows = resolveDates(text, now, timezone);
  const wide = cue || windows.length > 0;

  const windowTurns = windows.flatMap((w) => turnsInWindow(userId, w.from, w.to, conversationId, 16));
  const lastTime = lastTimeCue.test(text) ? lastOtherConversationTurns(userId, conversationId, 10) : [];
  const keywordTurns = lastTime.length ? [] : searchTurns(userId, text, conversationId, wide ? 8 : 4);
  const semanticHits = lastTime.length ? [] : await semanticTurns(input, minSimilarity);
  const recent = lastOtherConversationTurns(userId, conversationId, 6);

  const scores = new Map<number, number>();
  const rows = new Map<number, TurnRow>();
  const addList = (list: TurnRow[], weight: number) => {
    list.forEach((row, index) => {
      scores.set(row.id, (scores.get(row.id) ?? 0) + weight / (rrfK + index + 1));
      rows.set(row.id, row);
    });
  };
  addList(windowTurns, weights.window);
  addList(lastTime, weights.lastTime);
  addList(keywordTurns, weights.keyword);
  addList(semanticHits, weights.semantic);
  const candidates = new Set(scores.keys());
  recent.forEach((row, index) => {
    if (candidates.has(row.id)) scores.set(row.id, (scores.get(row.id) ?? 0) + weights.recent / (rrfK + index + 1));
  });

  const ranked = [...candidates].sort((a, b) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0)).map((id) => rows.get(id)!);

  const chosen = new Map<number, TurnRow>();
  let used = 0;
  const cost = (turn: TurnRow) => tokensOf(clip(plainContent(turn.content), turn.role === "user" ? 500 : 1400)) + 14;
  const claimReserve = Math.min(280, Math.floor(budget * 0.2));

  const digestBudget = cue && windows.length ? Math.min(450, Math.floor(budget * 0.3)) : 0;
  const digestLines: string[] = [];
  let digestUsed = 0;
  if (digestBudget > 0) {
    for (const w of windows) {
      const found = userTurnsInWindow(userId, w.from, w.to, conversationId, 80);
      if (!found.total) continue;
      const head = `Everything the user asked in ${w.label}: ${found.total} message${found.total === 1 ? "" : "s"} in ${found.conversations} conversation${found.conversations === 1 ? "" : "s"}.`;
      const entries: string[] = [];
      let room = digestBudget - digestUsed - tokensOf(head) - 20;
      for (const row of found.rows) {
        const line = `- ${formatLocal(row.created_at, timezone).slice(11)} ${clip(plainContent(row.content), 100)}`;
        if (tokensOf(line) > room) break;
        room -= tokensOf(line);
        entries.push(line);
      }
      const partial = entries.length < found.total ? ` Only the first ${entries.length} are listed, so say the list may be incomplete.` : "";
      const block = [`${head}${partial}`, ...entries];
      digestUsed += block.reduce((sum, l) => sum + tokensOf(l), 0);
      digestLines.push(...block);
    }
  }
  used += digestUsed;

  for (const turn of ranked) {
    if (chosen.has(turn.id)) continue;
    const group = [turn];
    const partner = partnerTurn(turn);
    if (partner && !chosen.has(partner.id)) group.push(partner);
    const groupCost = group.reduce((sum, t) => sum + cost(t), 0);
    if (used + groupCost > budget - claimReserve) continue;
    for (const t of group) chosen.set(t.id, t);
    used += groupCost;
  }

  const ordered = [...chosen.values()].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id - b.id);

  const claimMap = new Map<number, ClaimRow>();
  for (const claim of claimsForTurns(ordered.map((t) => t.id))) claimMap.set(claim.id, claim);
  for (const claim of searchClaims(userId, text, 8)) if (!claimMap.has(claim.id)) claimMap.set(claim.id, claim);

  const claimLines: string[] = [];
  const claims: ClaimRow[] = [];
  for (const c of [...claimMap.values()].sort((a, b) => a.said_at.localeCompare(b.said_at))) {
    const source = c.source_url ? ` source: ${c.source_url};` : "";
    const line = `- (fact ${c.id}) ${formatLocal(c.said_at, timezone).slice(0, 10)}: ${c.subject} | ${c.attribute} = ${c.value} (${source} ${c.evidence === "supported" ? "matched its source text" : "stated, not verified against a source"})`;
    if (used + tokensOf(line) > budget) break;
    used += tokensOf(line);
    claimLines.push(line);
    claims.push(c);
  }

  const lines: string[] = [];
  if (windows.length && cue && !windowTurns.length) {
    for (const w of windows) {
      lines.push(`No saved conversations were found for ${w.label}. If the user asks about that date, say so plainly and do not guess.`);
    }
  }
  if (digestLines.length) lines.push(...digestLines);
  if (ordered.length) {
    lines.push("Past messages (oldest first, times in the user's timezone):");
    for (const turn of ordered) {
      const who = turn.role === "user" ? "user" : "you";
      lines.push(`[${formatLocal(turn.created_at, timezone)}] ${who}: ${clip(plainContent(turn.content), turn.role === "user" ? 500 : 1400)}`);
    }
  }
  if (claimLines.length) {
    lines.push("Facts you stated earlier, with the date you said them. These are what you said at the time, not confirmed truth today:");
    lines.push(...claimLines);
  }

  return {
    text: lines.join("\n"),
    turnCount: ordered.length,
    claimCount: claims.length,
    claims,
    windows,
    signals: { window: windowTurns.length, lastTime: lastTime.length, keyword: keywordTurns.length, semantic: semanticHits.length },
    tokens: used,
  };
}
