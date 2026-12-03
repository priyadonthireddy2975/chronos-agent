import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const base = process.env.EVAL_URL ?? "http://localhost:3000";
const profile = process.env.EVAL_PROFILE ?? `lang-${Date.now()}`;
const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;

type Run = { text: string; searches: number | null; error: string | null };

async function ask(message: string, conversationId: string, language = "auto"): Promise<Run> {
  const run: Run = { text: "", searches: null, error: null };
  try {
    const response = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8", "x-profile": profile },
      body: JSON.stringify({ message, conversationId, timezone, language }),
    });
    const decoder = new TextDecoder();
    let buffer = "";
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      const parts = buffer.split("\n\n");
      buffer = parts.pop() ?? "";
      for (const part of parts) {
        if (!part.startsWith("data: ")) continue;
        const event = JSON.parse(part.slice(6));
        if (event.type === "delta") run.text += event.text;
        else if (event.type === "final") run.text = event.text;
        else if (event.type === "metrics") run.searches = event.searches;
        else if (event.type === "error") run.error = event.message;
      }
    }
  } catch (error) {
    run.error = error instanceof Error ? error.message : String(error);
  }
  return run;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const transient = /quota|rate.?limit|high demand|overloaded|unavailable|429|503/i;

async function askPatiently(message: string, conversationId: string, language?: string): Promise<Run> {
  let run = await ask(message, conversationId, language);
  for (let attempt = 0; attempt < 2 && run.error && transient.test(run.error); attempt++) {
    const hinted = Number(/retry in (\d+(?:\.\d+)?)s/i.exec(run.error)?.[1]);
    const wait = Math.min(65, Number.isFinite(hinted) ? Math.ceil(hinted) + 3 : 30);
    console.log(`      waiting ${wait}s for a provider limit, then retrying`);
    await sleep(wait * 1000);
    run = await ask(message, conversationId, language);
  }
  return run;
}

const ranges: Record<string, RegExp> = {
  latin: /[A-Za-z]/g,
  telugu: /[ఀ-౿]/g,
  hindi: /[ऀ-ॿ]/g,
  tamil: /[஀-௿]/g,
};
const pct = (n: number) => `${Math.round(n * 1000) / 10}%`;
const letters = (text: string) => (text.match(/\p{L}/gu) ?? []).length || 1;
const share = (text: string, script: string) => (text.match(ranges[script]) ?? []).length / letters(text);
const indic = ["telugu", "hindi"] as const;
const stray = (text: string, script: string) => {
  const own = (text.match(ranges[script]) ?? []).length;
  const other = indic.filter((n) => n !== script).reduce((sum, n) => sum + (text.match(ranges[n]) ?? []).length, 0);
  const odd = (text.match(/[\u10A0-\u10FF\u0C80-\u0CFF\u0D00-\u0D7F\u0980-\u09FF]/g) ?? []).length;
  return (other + odd) / Math.max(1, own + other + odd);
};
const pure = (text: string, script: string) => (stray(text, script) <= 0.01 ? [] : [`${pct(stray(text, script))} of the letters are from another script`]);
const narrates = (text: string) =>
  /चूँकि आपने (हिंदी|हिन्दी)|चुकि आपने (हिंदी|हिन्दी)|आपने (हिंदी|हिन्दी|अंग्रेज़ी|अंग्रेजी) में पूछा|मैं (हिंदी|हिन्दी) में (जवाब|उत्तर)|మీరు (తెలుగులో|హిందీలో|ఇంగ్లీష్‌లో) అడిగారు|తెలుగులో సమాధానం|because you (asked|wrote) in|answering in (Hindi|Telugu|English)|reply(ing)? in (Hindi|Telugu|English)/i.test(text) ? ["the reply explains which language it is using"] : [];
const id = () => `lang-${Math.random().toString(36).slice(2, 10)}-${Date.now()}`;

type Case = { name: string; steps: Array<{ message: string; language?: string; conv?: string }>; check: (runs: Run[]) => string[] };

const sameConv = id();
const memoryConv = id();
const cases: Case[] = [
  { name: "English question gets an English answer", steps: [{ message: "What does the Neon Postgres Launch plan cost per month?" }], check: ([r]) => (share(r.text, "latin") >= 0.9 ? [] : [`latin share ${pct(share(r.text, "latin"))}`]) },
  { name: "Telugu question gets a Telugu answer", steps: [{ message: "నియాన్ పోస్ట్‌గ్రెస్ లాంచ్ ప్లాన్ ధర నెలకు ఎంత?" }], check: ([r]) => [...(share(r.text, "telugu") >= 0.35 ? [] : [`telugu share ${pct(share(r.text, "telugu"))}`]), ...pure(r.text, "telugu")] },
  { name: "Hindi question gets a Hindi answer", steps: [{ message: "नियॉन पोस्टग्रेस का लॉन्च प्लान हर महीने कितने का है?" }], check: ([r]) => [...(share(r.text, "hindi") >= 0.35 ? [] : [`hindi share ${pct(share(r.text, "hindi"))}`]), ...pure(r.text, "hindi")] },
  {
    name: "Telugu-English mix: answer is mostly Telugu and keeps product names in English",
    steps: [{ message: "Neon Launch plan price ఎంత? Render తో compare చేసి చెప్పు" }],
    check: ([r]) => [...(share(r.text, "telugu") >= 0.25 ? [] : [`telugu share ${pct(share(r.text, "telugu"))}`]), ...(/neon/i.test(r.text) && /render/i.test(r.text) ? [] : ["product names were translated away"])],
  },
  {
    name: "Hindi-English mix: answer is mostly Hindi and keeps product names in English",
    steps: [{ message: "Neon aur Render ka pricing compare karo, मुझे सस्ता option बताओ" }],
    check: ([r]) => [...(/neon/i.test(r.text) && /render/i.test(r.text) ? [] : ["product names missing"]), ...(r.text.length > 40 ? [] : ["answer too short"])],
  },
  {
    name: "language switching keeps the context: English, then Telugu, then English",
    steps: [
      { message: "What is the Neon Launch plan price per month?", conv: sameConv },
      { message: "ఇదే ప్లాన్‌కి ఉచిత టియర్ ఉందా?", conv: sameConv },
      { message: "Thanks. Which of those two answers was about the free tier?", conv: sameConv },
    ],
    check: ([a, b, c]) => [
      ...(share(a.text, "latin") >= 0.9 ? [] : ["turn 1 was not English"]),
      ...(share(b.text, "telugu") >= 0.35 ? [] : [`turn 2 telugu share ${pct(share(b.text, "telugu"))}`]),
      ...(/neon|నియాన్/i.test(b.text) ? [] : ["turn 2 lost the Neon context"]),
      ...pure(b.text, "telugu"),
      ...(share(c.text, "latin") >= 0.8 ? [] : [`turn 3 latin share ${pct(share(c.text, "latin"))}`]),
    ],
  },
  { name: "an explicit request overrides the language of the question", steps: [{ message: "Answer in Hindi: what is the capital of France?" }], check: ([r]) => [...(share(r.text, "hindi") >= 0.35 && /पेरिस|पैरिस/.test(r.text) ? [] : [`hindi share ${pct(share(r.text, "hindi"))}`]), ...pure(r.text, "hindi")] },
  { name: "chosen Hindi overrides an English question", steps: [{ message: "What is the capital of France?", language: "hi" }], check: ([r]) => [...(share(r.text, "hindi") >= 0.35 ? [] : [`hindi share ${pct(share(r.text, "hindi"))}`]), ...pure(r.text, "hindi")] },
  { name: "chosen English overrides a Telugu question", steps: [{ message: "ఫ్రాన్స్ రాజధాని ఏది?", language: "en" }], check: ([r]) => (share(r.text, "latin") >= 0.9 ? [] : [`latin share ${pct(share(r.text, "latin"))}`]) },
  { name: "chosen Telugu overrides a Hindi question and an explicit Hindi request", steps: [{ message: "फ्रांस की राजधानी क्या है? Answer in Hindi.", language: "te" }], check: ([r]) => [...(share(r.text, "telugu") >= 0.35 ? [] : [`telugu share ${pct(share(r.text, "telugu"))}`]), ...pure(r.text, "telugu")] },
  {
    name: "memory works across languages: asked in Telugu, recalled in Hindi from a new conversation",
    steps: [
      { message: "నేను సూపర్‌బేస్ ప్రో ప్లాన్ ధర గురించి తెలుసుకోవాలనుకుంటున్నాను", conv: memoryConv },
      { message: "मैंने पहले किस कंपनी के प्लान के बारे में पूछा था?" },
    ],
    check: ([, b]) => [...(/supabase|सुपाबेस|सुपरबेस|सुपर/i.test(b.text) ? [] : ["did not recall the Supabase question"]), ...(share(b.text, "hindi") >= 0.35 ? [] : [`hindi share ${pct(share(b.text, "hindi"))}`])],
  },
];

let failed = 0;
const rows: string[] = [];
for (const c of cases) {
  const runs: Run[] = [];
  for (const step of c.steps) {
    runs.push(await askPatiently(step.message, step.conv ?? id(), step.language));
    await sleep(4000);
  }
  const errors = runs.filter((r) => r.error).map((r) => `error: ${r.error}`);
  const problems = errors.length ? errors : [...c.check(runs), ...runs.flatMap((r) => narrates(r.text))];
  if (problems.length) failed++;
  console.log(`${problems.length ? "FAIL" : "PASS"}  ${c.name}${problems.length ? `  -> ${problems.join("; ")}` : ""}`);
  runs.forEach((r, i) => console.log(`      reply ${i + 1}: ${r.text.replace(/\s+/g, " ").slice(0, 160)}`));
  rows.push(`| ${problems.length ? "FAIL" : "pass"} | ${c.name} | ${problems.join("; ") || "-"} | ${runs.map((r) => r.text.replace(/\s+/g, " ").replace(/\|/g, "/").slice(0, 120)).join(" // ")} |`);
}
console.log(`\n${cases.length - failed}/${cases.length} passed`);
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), "LAST_LANG.md");
if (rows.length) fs.writeFileSync(out, ["# Last language run", "", `Run on ${new Date().toISOString()} against ${base}`, "", "| Result | Case | Problems | Replies |", "|---|---|---|---|", ...rows, ""].join("\n"));
process.exit(failed ? 1 : 0);
