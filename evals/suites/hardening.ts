import { readHost } from "../../src/config.js";
import { mergeConsecutive } from "../../src/history.js";
import { deferJob, enqueueJob, nextJob, finishJob } from "../../src/memory/db.js";
import type { Register } from "./util.js";

export default function register(test: Register) {
  test("hardening: the server listens on this computer only unless HOST is set", () => {
    return readHost({}) === "127.0.0.1" && readHost({ HOST: "  " }) === "127.0.0.1" && readHost({ HOST: "0.0.0.0" }) === "0.0.0.0";
  });
  test("hardening: unanswered questions are merged so the model never gets two user messages in a row", () => {
    const merged = mergeConsecutive([
      { role: "user", content: "first" },
      { role: "user", content: "second" },
      { role: "assistant", content: "answer" },
      { role: "user", content: "third" },
    ]);
    return merged.length === 3 && merged[0].role === "user" && merged[0].content === "first\n\nsecond" && merged[1].role === "assistant" && merged[2].content === "third" && mergeConsecutive([]).length === 0;
  });
  test("hardening: a job that cannot run yet is deferred with its attempts kept, then runs later", () => {
    enqueueJob("extract_claims", { marker: "defer-test" });
    let job = nextJob();
    while (job && !job.payload.includes("defer-test")) {
      finishJob(job.id);
      job = nextJob();
    }
    if (!job) return false;
    const id = job.id;
    const attempts = job.attempts;
    deferJob(job.id, 60_000);
    const none = nextJob();
    if (none && none.id === id) return false;
    if (none) finishJob(none.id);
    deferJob(id, -1000);
    const again = nextJob();
    const ok = Boolean(again) && again!.id === id && again!.attempts === attempts;
    if (again) finishJob(again.id);
    return ok;
  });
}
