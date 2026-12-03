import "dotenv/config";
import { addClaims, addTurn, db } from "../src/memory/db.js";
import { localToday, safeTimezone } from "../src/time.js";

const timezone = safeTimezone(process.env.SEED_TIMEZONE ?? "Asia/Kolkata");
const userId = process.argv[2] ?? process.env.SEED_PROFILE ?? "default";
const prefix = userId === "default" ? "seed-" : `seed-${userId}-`;

function utcFor(daysAgo: number, hour: number, minute: number) {
  const today = localToday(new Date(), timezone);
  const base = Date.UTC(today.y, today.m - 1, today.d - daysAgo, hour, minute);
  const guess = new Date(base);
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(guess);
  const o: Record<string, number> = {};
  for (const p of parts) if (p.type !== "literal") o[p.type] = Number(p.value);
  const offset = Date.UTC(o.year, o.month - 1, o.day, o.hour, o.minute, o.second) - guess.getTime();
  return new Date(base - offset).toISOString();
}

function daysSince(weekday: number) {
  const today = localToday(new Date(), timezone);
  const current = new Date(Date.UTC(today.y, today.m - 1, today.d)).getUTCDay();
  const diff = (current - weekday + 7) % 7;
  return diff === 0 ? 7 : diff;
}

function daysSinceDate(month: number, day: number) {
  const today = localToday(new Date(), timezone);
  let year = today.y;
  if (Date.UTC(year, month - 1, day) > Date.UTC(today.y, today.m - 1, today.d)) year -= 1;
  return Math.round((Date.UTC(today.y, today.m - 1, today.d) - Date.UTC(year, month - 1, day)) / 86_400_000);
}

db.prepare("delete from claims where turn_id in (select id from turns where user_id = ? and conversation_id like 'seed-%')").run(userId);
db.prepare("delete from turn_embeddings where turn_id in (select id from turns where user_id = ? and conversation_id like 'seed-%')").run(userId);
db.prepare("delete from turns where user_id = ? and conversation_id like 'seed-%'").run(userId);

type Seed = {
  conversationId: string;
  daysAgo: number;
  question: string;
  answer: string;
  claims: Array<{ subject: string; attribute: string; value: string; url: string }>;
};

const seeds: Seed[] = [
  {
    conversationId: `${prefix}crm-shortlist`,
    daysAgo: daysSince(1),
    question:
      "We are shortlisting 5 CRM tools for a 20-person sales team: HubSpot, Pipedrive, Zoho CRM, Salesforce and Freshsales. What does each cost per seat?",
    answer:
      "Demo data. Starting prices per seat per month, billed annually: HubSpot Starter $15, Pipedrive Essential $14, Zoho CRM Standard $14, Salesforce Starter $25, Freshsales Growth $9. For 20 users the cheapest is Freshsales and the most expensive is Salesforce.",
    claims: [
      { subject: "HubSpot Sales Hub Starter", attribute: "price per seat per month", value: "$15", url: "https://www.hubspot.com/pricing/sales" },
      { subject: "Pipedrive Essential", attribute: "price per seat per month", value: "$14", url: "https://www.pipedrive.com/en/pricing" },
      { subject: "Zoho CRM Standard", attribute: "price per seat per month", value: "$14", url: "https://www.zoho.com/crm/zohocrm-pricing.html" },
      { subject: "Salesforce Starter", attribute: "price per seat per month", value: "$25", url: "https://www.salesforce.com/sales/pricing/" },
      { subject: "Freshsales Growth", attribute: "price per seat per month", value: "$9", url: "https://www.freshworks.com/crm/pricing/" },
    ],
  },
  {
    conversationId: `${prefix}postgres-hosting`,
    daysAgo: daysSince(2),
    question: "Which managed Postgres hosting options are good for a small startup, and what do they cost?",
    answer:
      "Demo data. Neon has a free tier and its Launch plan starts at $19 per month. Supabase Pro starts at $25 per month. Render Postgres starts at $6 per month for the smallest paid instance. For a small startup, Neon or Supabase is usually the simplest start.",
    claims: [
      { subject: "Neon Launch plan", attribute: "price per month", value: "$19", url: "https://neon.com/pricing" },
      { subject: "Supabase Pro", attribute: "price per month", value: "$25", url: "https://supabase.com/pricing" },
      { subject: "Render Postgres", attribute: "starting price per month", value: "$6", url: "https://render.com/pricing" },
    ],
  },
  {
    conversationId: `${prefix}node-version`,
    daysAgo: daysSinceDate(11, 3),
    question: "What is the latest stable Node.js version and when does Node 20 reach end of life?",
    answer:
      "Demo data. At that time the latest Node.js LTS line was 22, and Node 20 was scheduled to reach end of life in April 2026.",
    claims: [
      { subject: "Node.js", attribute: "latest LTS line", value: "22", url: "https://nodejs.org/en/about/previous-releases" },
      { subject: "Node.js 20", attribute: "end of life", value: "April 2026", url: "https://nodejs.org/en/about/previous-releases" },
    ],
  },
];

for (const seed of seeds) {
  const asked = utcFor(seed.daysAgo, 9, 35);
  const answered = utcFor(seed.daysAgo, 9, 36);
  addTurn(userId, seed.conversationId, "user", seed.question, null, asked);
  const turnId = addTurn(userId, seed.conversationId, "assistant", seed.answer, null, answered);
  addClaims(
    userId,
    turnId,
    answered,
    seed.claims.map((c) => ({ subject: c.subject, attribute: c.attribute, value: c.value, sourceUrl: c.url, sourcePublished: null, evidence: "stated" as const })),
  );
  console.log(`seeded ${seed.conversationId} (${asked.slice(0, 10)})`);
}
