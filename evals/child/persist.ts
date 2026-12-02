const mode = process.argv[2];
const db = await import("../../src/memory/db.js");
const { buildMemoryPack } = await import("../../src/memory/retrieve.js");

if (mode === "write") {
  const user = db.addTurn("keep", "restart-chat", "user", "We compared Zorbex and Quillfin hosting plans", null, "2026-11-24T04:00:00.000Z");
  const answer = db.addTurn("keep", "restart-chat", "assistant", "Zorbex Basic is $6 per month and Quillfin Basic is $18 per month.", null, "2026-11-24T04:01:00.000Z");
  db.addClaims("keep", Number(answer), "2026-11-24T04:01:00.000Z", [
    { subject: "Zorbex Basic", attribute: "price per month", value: "$6", sourceUrl: null, sourcePublished: null, evidence: "stated" },
  ]);
  db.enqueueJob("embed_turn", { turnId: Number(user) });
  console.log(JSON.stringify({ wrote: [Number(user), Number(answer)] }));
} else {
  const turns = db.conversationTurns("keep", "restart-chat");
  const pack = await buildMemoryPack({
    userId: "keep",
    conversationId: "new",
    text: "What did we compare on 24 November?",
    now: new Date("2026-12-01T09:00:00Z"),
    timezone: "Asia/Kolkata",
    embedQuery: async () => new Float32Array(8),
  });
  const jobs = db.pendingJobCount();
  db.db.prepare("update jobs set status = 'running'").run();
  db.recoverJobs();
  console.log(JSON.stringify({ turns: turns.length, claims: pack.claimCount, recalled: pack.text.includes("Zorbex Basic is $6"), jobs, requeued: db.pendingJobCount() }));
}
process.exit(0);
