import { idleFor } from "../activity.js";
import { config } from "../config.js";
import {
  enqueueJob,
  failJob,
  finishJob,
  getTurn,
  hasEmbedding,
  hasPendingEmbedJob,
  nextJob,
  recoverJobs,
  saveEmbedding,
  turnsMissingEmbedding,
  type JobRow,
} from "../memory/db.js";
import { embedText } from "../memory/embed.js";
import { extractAndStoreClaims, type ExtractPayload } from "../memory/claims.js";

async function handle(job: JobRow) {
  const payload = JSON.parse(job.payload);
  if (job.type === "embed_turn") {
    if (!config.hasGeminiKey) return;
    const turn = getTurn(payload.turnId);
    if (!turn || hasEmbedding(turn.id, config.embeddingModel)) return;
    const vector = await embedText(turn.content, "document", 20_000);
    saveEmbedding(turn.id, config.embeddingModel, vector);
    return;
  }
  if (job.type === "extract_claims") {
    if (!config.hasLlmKey) return;
    await extractAndStoreClaims(payload as ExtractPayload);
  }
}

export function startWorker() {
  recoverJobs();
  if (config.hasGeminiKey) {
    for (const { id } of turnsMissingEmbedding(config.embeddingModel, 500)) {
      if (!hasPendingEmbedJob(id)) enqueueJob("embed_turn", { turnId: id });
    }
  }

  let busy = false;
  const tick = async () => {
    if (busy || !idleFor(config.backgroundIdleMs)) return;
    const job = nextJob();
    if (!job) return;
    busy = true;
    try {
      await handle(job);
      finishJob(job.id);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`job ${job.id} (${job.type}) failed:`, message);
      failJob(job, message.slice(0, 300));
    } finally {
      busy = false;
    }
  };
  setInterval(tick, 1200);
}
