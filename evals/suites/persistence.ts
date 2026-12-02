import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Register } from "./util.js";

const child = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "child", "persist.ts");

function run(mode: string, dbPath: string) {
  const out = execFileSync(process.execPath, ["--import", "tsx", child, mode], {
    env: { ...process.env, DB_PATH: dbPath, GOOGLE_GENERATIVE_AI_API_KEY: "" },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return JSON.parse(out.trim().split("\n").pop() as string);
}

export default function register(test: Register) {
  test("persistence: conversations, remembered facts and queued jobs survive a full process restart", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chronos-restart-"));
    const dbPath = path.join(dir, "restart.db");
    try {
      run("write", dbPath);
      const after = run("read", dbPath);
      return after.turns === 2 && after.claims === 1 && after.recalled === true && after.jobs >= 1 && after.requeued >= 1;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  test("persistence: a second restart still returns the same data", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "chronos-restart-"));
    const dbPath = path.join(dir, "restart.db");
    try {
      run("write", dbPath);
      run("read", dbPath);
      const again = run("read", dbPath);
      return again.turns === 2 && again.recalled === true;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
}
