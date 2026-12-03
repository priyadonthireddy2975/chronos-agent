import { addTurn } from "../../src/memory/db.js";
import { buildMemoryPack } from "../../src/memory/retrieve.js";
import type { Register } from "./util.js";

const now = new Date("2026-12-01T09:00:00Z");
const embedQuery = async () => new Float32Array(8);
const ask = (userId: string, text: string, tokenBudget?: number) =>
  buildMemoryPack({ userId, conversationId: "asking-now", text, now, timezone: "Asia/Kolkata", embedQuery, tokenBudget });

function seedDay(userId: string, count: number, conversations: number) {
  for (let i = 0; i < count; i++) {
    const at = new Date(Date.UTC(2026, 10, 30, 4, 0, 0) + i * 120_000).toISOString();
    const conv = `${userId}-conv-${i % conversations}`;
    addTurn(userId, conv, "user", `Question number ${i + 1} about topic ${i + 1}`, null, at);
    addTurn(userId, conv, "assistant", `Answer number ${i + 1}`, null, new Date(Date.parse(at) + 1000).toISOString());
  }
}

seedDay("recap-small", 9, 3);
seedDay("recap-large", 70, 5);

export default function register(test: Register) {
  test("recall: asking about a whole day lists every question from that day, with counts", async () => {
    const pack = await ask("recap-small", "What did we discuss yesterday?");
    const listed = (pack.text.match(/Question number \d+/g) ?? []).length;
    return /9 messages in 3 conversations/.test(pack.text) && listed >= 9 && !/may be incomplete/.test(pack.text);
  });
  test("recall: a very busy day says plainly that the list is partial instead of implying it is complete", async () => {
    const pack = await ask("recap-large", "What did we discuss yesterday?");
    return /70 messages in 5 conversations/.test(pack.text) && /may be incomplete/.test(pack.text);
  });
  test("recall: the day summary never breaks the memory token budget", async () => {
    const small = await ask("recap-small", "What did we discuss yesterday?", 600);
    const large = await ask("recap-large", "What did we discuss yesterday?", 1500);
    return small.tokens <= 600 && large.tokens <= 1500;
  });
  test("recall: an ordinary question does not get a day summary", async () => {
    const pack = await ask("recap-small", "Explain how a hash map works");
    return !/Everything the user asked/.test(pack.text);
  });
  test("recall: another profile's day is never summarised", async () => {
    const pack = await ask("recap-other", "What did we discuss yesterday?");
    return !/Question number/.test(pack.text);
  });
}
