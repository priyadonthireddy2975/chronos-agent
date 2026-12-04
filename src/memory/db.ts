import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { chunkText, titleFrom } from "../attachments.js";

const dbPath = path.resolve(process.env.DB_PATH ?? "data/chronos.db");
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

export const db = new Database(dbPath);
db.pragma("journal_mode = WAL");

db.exec(`
create table if not exists turns (
  id integer primary key autoincrement,
  user_id text not null,
  conversation_id text not null,
  role text not null check (role in ('user','assistant')),
  content text not null,
  sources_json text,
  created_at text not null
);
create index if not exists idx_turns_user_time on turns (user_id, created_at);
create index if not exists idx_turns_conv on turns (conversation_id, id);
create virtual table if not exists turns_fts using fts5(content, content='turns', content_rowid='id');
create trigger if not exists turns_ai after insert on turns begin
  insert into turns_fts(rowid, content) values (new.id, new.content);
end;
create trigger if not exists turns_ad after delete on turns begin
  insert into turns_fts(turns_fts, rowid, content) values ('delete', old.id, old.content);
end;

create table if not exists claims (
  id integer primary key autoincrement,
  user_id text not null,
  turn_id integer not null references turns(id),
  subject text not null,
  attribute text not null,
  value text not null,
  source_url text,
  source_published text,
  said_at text not null,
  retrieved_at text
);
create index if not exists idx_claims_user_time on claims (user_id, said_at);
create virtual table if not exists claims_fts using fts5(subject, attribute, value, content='claims', content_rowid='id');
create trigger if not exists claims_ai after insert on claims begin
  insert into claims_fts(rowid, subject, attribute, value) values (new.id, new.subject, new.attribute, new.value);
end;
create trigger if not exists claims_ad after delete on claims begin
  insert into claims_fts(claims_fts, rowid, subject, attribute, value) values ('delete', old.id, old.subject, old.attribute, old.value);
end;

create table if not exists turn_embeddings (
  turn_id integer primary key references turns(id),
  model text not null,
  dim integer not null,
  vector blob not null
);

create table if not exists attachments (
  id integer primary key autoincrement,
  user_id text not null,
  conversation_id text not null,
  turn_id integer not null references turns(id),
  idx integer not null,
  chars integer not null,
  text text not null,
  created_at text not null
);
create index if not exists idx_attachments_turn on attachments (turn_id);
create index if not exists idx_attachments_conv on attachments (user_id, conversation_id, turn_id);
create table if not exists attachment_chunks (
  id integer primary key autoincrement,
  attachment_id integer not null references attachments(id),
  user_id text not null,
  conversation_id text not null,
  turn_id integer not null,
  seq integer not null,
  text text not null
);
create index if not exists idx_chunks_attachment on attachment_chunks (attachment_id, seq);
create virtual table if not exists attachment_chunks_fts using fts5(text, content='attachment_chunks', content_rowid='id');
create trigger if not exists attachment_chunks_ai after insert on attachment_chunks begin
  insert into attachment_chunks_fts(rowid, text) values (new.id, new.text);
end;

create table if not exists jobs (
  id integer primary key autoincrement,
  type text not null,
  payload text not null,
  status text not null default 'pending',
  attempts integer not null default 0,
  run_after text not null,
  last_error text,
  created_at text not null
);
create index if not exists idx_jobs_status on jobs (status, run_after);
`);

const claimColumns = db.prepare("pragma table_info(claims)").all() as Array<{ name: string }>;
if (!claimColumns.some((c) => c.name === "evidence")) {
  db.exec("alter table claims add column evidence text not null default 'stated'");
}

export type TurnRow = {
  id: number;
  user_id: string;
  conversation_id: string;
  role: "user" | "assistant";
  content: string;
  sources_json: string | null;
  created_at: string;
};

export type ClaimRow = {
  id: number;
  user_id: string;
  turn_id: number;
  subject: string;
  attribute: string;
  value: string;
  source_url: string | null;
  source_published: string | null;
  said_at: string;
  retrieved_at: string | null;
  evidence: "supported" | "stated";
};

export type JobRow = {
  id: number;
  type: string;
  payload: string;
  status: string;
  attempts: number;
  run_after: string;
  last_error: string | null;
};

const stop = new Set(
  "the and for with that this what when where which who whom how are was were has have had can could would should did does you your our any all not but from into about than then them they their there here been being will just also very more most some such only over under again still last since ago tell told said asked ask".split(
    " ",
  ),
);

export function ftsQuery(text: string) {
  const tokens = text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}.+#-]{2,}/gu) ?? [];
  const unique = [...new Set(tokens.filter((t) => !stop.has(t)))].slice(0, 12);
  return unique.map((t) => `"${t.replace(/"/g, "")}"`).join(" OR ");
}

const insertTurn = db.prepare(
  "insert into turns (user_id, conversation_id, role, content, sources_json, created_at) values (?, ?, ?, ?, ?, ?)",
);
const insertJob = db.prepare(
  "insert into jobs (type, payload, status, attempts, run_after, created_at) values (?, ?, 'pending', 0, ?, ?)",
);

export function enqueueJob(type: string, payload: object, runAfter: string = new Date().toISOString()) {
  insertJob.run(type, JSON.stringify(payload), runAfter, new Date().toISOString());
}

export type NewJob = { type: string; payload: object };

export const addTurnWithJobs = db.transaction(
  (
    userId: string,
    conversationId: string,
    role: "user" | "assistant",
    content: string,
    sourcesJson: string | null,
    createdAt: string,
    makeJobs?: (turnId: number) => NewJob[],
  ) => {
    const turnId = Number(insertTurn.run(userId, conversationId, role, content, sourcesJson, createdAt).lastInsertRowid);
    if (content.trim()) enqueueJob("embed_turn", { turnId });
    for (const job of makeJobs?.(turnId) ?? []) enqueueJob(job.type, job.payload);
    return turnId;
  },
);

export function addTurn(
  userId: string,
  conversationId: string,
  role: "user" | "assistant",
  content: string,
  sourcesJson: string | null = null,
  createdAt: string = new Date().toISOString(),
) {
  return addTurnWithJobs(userId, conversationId, role, content, sourcesJson, createdAt);
}

export function recentTurns(userId: string, conversationId: string, limit: number): TurnRow[] {
  const rows = db
    .prepare("select * from turns where user_id = ? and conversation_id = ? order by id desc limit ?")
    .all(userId, conversationId, limit) as TurnRow[];
  return rows.reverse();
}

export function conversationTurns(userId: string, conversationId: string) {
  return db
    .prepare("select * from turns where user_id = ? and conversation_id = ? order by id asc")
    .all(userId, conversationId) as TurnRow[];
}

export function listConversations(userId: string, limit: number) {
  const rows = db
    .prepare(
      `select conversation_id as id, min(created_at) as started_at, max(created_at) as last_at, count(*) as turns
       from turns where user_id = ? group by conversation_id order by last_at desc limit ?`,
    )
    .all(userId, limit) as Array<{ id: string; started_at: string; last_at: string; turns: number }>;
  return rows.map((row) => {
    const first = firstUserTurnPreview(userId, row.id);
    return { ...row, title: first ? titleFrom(first.head, first.hasAttachment) : "Conversation" };
  });
}

export function turnsInWindow(userId: string, from: string, to: string, excludeConversation: string, limit: number) {
  return db
    .prepare(
      "select * from turns where user_id = ? and created_at between ? and ? and conversation_id != ? order by created_at asc limit ?",
    )
    .all(userId, from, to, excludeConversation, limit) as TurnRow[];
}

export function userTurnsInWindow(userId: string, from: string, to: string, excludeConversation: string, limit: number) {
  const total = db
    .prepare("select count(*) as n, count(distinct conversation_id) as c from turns where user_id = ? and role = 'user' and created_at between ? and ? and conversation_id != ?")
    .get(userId, from, to, excludeConversation) as { n: number; c: number };
  const rows = db
    .prepare("select * from turns where user_id = ? and role = 'user' and created_at between ? and ? and conversation_id != ? order by created_at asc limit ?")
    .all(userId, from, to, excludeConversation, limit) as TurnRow[];
  return { rows, total: total.n, conversations: total.c };
}

export function searchTurns(userId: string, query: string, excludeConversation: string, limit: number) {
  const q = ftsQuery(query);
  if (!q) return [] as TurnRow[];
  return db
    .prepare(
      `select t.* from turns_fts
       join turns t on t.id = turns_fts.rowid
       where turns_fts match ? and t.user_id = ? and t.conversation_id != ?
       order by bm25(turns_fts) limit ?`,
    )
    .all(q, userId, excludeConversation, limit) as TurnRow[];
}

export function lastOtherConversationTurns(userId: string, excludeConversation: string, limit: number) {
  const latest = db
    .prepare(
      "select conversation_id from turns where user_id = ? and conversation_id != ? order by created_at desc limit 1",
    )
    .get(userId, excludeConversation) as { conversation_id: string } | undefined;
  if (!latest) return [] as TurnRow[];
  return db
    .prepare("select * from turns where conversation_id = ? and user_id = ? order by id asc limit ?")
    .all(latest.conversation_id, userId, limit) as TurnRow[];
}

export function turnsById(ids: number[]) {
  if (!ids.length) return [] as TurnRow[];
  const marks = ids.map(() => "?").join(",");
  return db.prepare(`select * from turns where id in (${marks}) order by created_at asc, id asc`).all(...ids) as TurnRow[];
}

export function partnerTurn(turn: TurnRow): TurnRow | undefined {
  if (turn.role === "user") {
    return db
      .prepare("select * from turns where conversation_id = ? and user_id = ? and role = 'assistant' and id > ? order by id asc limit 1")
      .get(turn.conversation_id, turn.user_id, turn.id) as TurnRow | undefined;
  }
  return db
    .prepare("select * from turns where conversation_id = ? and user_id = ? and role = 'user' and id < ? order by id desc limit 1")
    .get(turn.conversation_id, turn.user_id, turn.id) as TurnRow | undefined;
}

export type NewClaim = {
  subject: string;
  attribute: string;
  value: string;
  sourceUrl: string | null;
  sourcePublished: string | null;
  evidence: "supported" | "stated";
};

export function addClaims(userId: string, turnId: number, saidAt: string, claims: NewClaim[]) {
  const insert = db.prepare(
    "insert into claims (user_id, turn_id, subject, attribute, value, source_url, source_published, said_at, retrieved_at, evidence) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const run = db.transaction((items: NewClaim[]) => {
    for (const c of items) {
      insert.run(userId, turnId, c.subject, c.attribute, c.value, c.sourceUrl, c.sourcePublished, saidAt, saidAt, c.evidence);
    }
  });
  run(claims);
}

export function hasClaimsForTurn(turnId: number) {
  return Boolean(db.prepare("select 1 from claims where turn_id = ? limit 1").get(turnId));
}

export function getClaim(userId: string, id: number) {
  return db.prepare("select * from claims where id = ? and user_id = ?").get(id, userId) as ClaimRow | undefined;
}

export function searchClaims(userId: string, query: string, limit: number) {
  const q = ftsQuery(query);
  if (!q) return [] as ClaimRow[];
  return db
    .prepare(
      `select c.* from claims_fts join claims c on c.id = claims_fts.rowid
       where claims_fts match ? and c.user_id = ? order by bm25(claims_fts) limit ?`,
    )
    .all(q, userId, limit) as ClaimRow[];
}

export function claimsForTurns(ids: number[]) {
  if (!ids.length) return [] as ClaimRow[];
  const marks = ids.map(() => "?").join(",");
  return db
    .prepare(`select * from claims where turn_id in (${marks}) order by said_at asc, id asc`)
    .all(...ids) as ClaimRow[];
}

export function saveEmbedding(turnId: number, model: string, vector: Float32Array) {
  const blob = Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength);
  db.prepare("insert or replace into turn_embeddings (turn_id, model, dim, vector) values (?, ?, ?, ?)").run(
    turnId,
    model,
    vector.length,
    blob,
  );
}

export function loadEmbeddings(userId: string, excludeConversation: string, model: string) {
  const rows = db
    .prepare(
      `select e.turn_id, e.vector from turn_embeddings e join turns t on t.id = e.turn_id
       where t.user_id = ? and t.conversation_id != ? and e.model = ?`,
    )
    .all(userId, excludeConversation, model) as Array<{ turn_id: number; vector: Buffer }>;
  return rows.map((row) => {
    const copy = row.vector.buffer.slice(row.vector.byteOffset, row.vector.byteOffset + row.vector.byteLength);
    return { turnId: row.turn_id, vector: new Float32Array(copy) };
  });
}

export function getTurn(id: number) {
  return db.prepare("select * from turns where id = ?").get(id) as TurnRow | undefined;
}

export function hasEmbedding(turnId: number, model: string) {
  return Boolean(db.prepare("select 1 from turn_embeddings where turn_id = ? and model = ?").get(turnId, model));
}

export function recoverJobs() {
  db.prepare("update jobs set status = 'pending' where status = 'running'").run();
  db.prepare("delete from jobs where status = 'done' and created_at < ?").run(
    new Date(Date.now() - 24 * 3600_000).toISOString(),
  );
}

export function nextJob(): JobRow | undefined {
  const take = db.transaction(() => {
    const job = db
      .prepare("select * from jobs where status = 'pending' and run_after <= ? order by id asc limit 1")
      .get(new Date().toISOString()) as JobRow | undefined;
    if (job) db.prepare("update jobs set status = 'running' where id = ?").run(job.id);
    return job;
  });
  return take();
}

export function finishJob(id: number) {
  db.prepare("update jobs set status = 'done' where id = ?").run(id);
}

export function deferJob(id: number, delayMs: number) {
  db.prepare("update jobs set status = 'pending', run_after = ? where id = ?").run(new Date(Date.now() + delayMs).toISOString(), id);
}

export function failJob(job: JobRow, error: string) {
  const attempts = job.attempts + 1;
  if (attempts >= 4) {
    db.prepare("update jobs set status = 'failed', attempts = ?, last_error = ? where id = ?").run(attempts, error, job.id);
    return;
  }
  const runAfter = new Date(Date.now() + attempts * 20_000).toISOString();
  db.prepare("update jobs set status = 'pending', attempts = ?, last_error = ?, run_after = ? where id = ?").run(
    attempts,
    error,
    runAfter,
    job.id,
  );
}

export function pendingJobCount() {
  return (db.prepare("select count(*) as n from jobs where status in ('pending','running')").get() as { n: number }).n;
}

export function turnsMissingEmbedding(model: string, limit: number) {
  return db
    .prepare(
      `select t.id from turns t left join turn_embeddings e on e.turn_id = t.id and e.model = ?
       where e.turn_id is null and trim(t.content) != '' order by t.id desc limit ?`,
    )
    .all(model, limit) as Array<{ id: number }>;
}

export function hasPendingEmbedJob(turnId: number) {
  return Boolean(
    db
      .prepare("select 1 from jobs where type = 'embed_turn' and status in ('pending','running') and payload = ? limit 1")
      .get(JSON.stringify({ turnId })),
  );
}

export type AttachmentRow = { id: number; user_id: string; conversation_id: string; turn_id: number; idx: number; chars: number; text: string; created_at: string };
export type ChunkRow = { id: number; attachment_id: number; turn_id: number; seq: number; text: string; idx: number; chars: number };

export const addUserTurn = db.transaction(
  (userId: string, conversationId: string, content: string, attachments: string[], createdAt: string) => {
    const turnId = addTurnWithJobs(userId, conversationId, "user", content, null, createdAt);
    const insertAttachment = db.prepare(
      "insert into attachments (user_id, conversation_id, turn_id, idx, chars, text, created_at) values (?, ?, ?, ?, ?, ?, ?)",
    );
    const insertChunk = db.prepare(
      "insert into attachment_chunks (attachment_id, user_id, conversation_id, turn_id, seq, text) values (?, ?, ?, ?, ?, ?)",
    );
    attachments.forEach((text, index) => {
      const id = Number(insertAttachment.run(userId, conversationId, turnId, index + 1, text.length, text, createdAt).lastInsertRowid);
      chunkText(text).forEach((chunk, seq) => insertChunk.run(id, userId, conversationId, turnId, seq, chunk));
    });
    return turnId;
  },
);

export function attachmentsForTurn(userId: string, turnId: number) {
  return db.prepare("select * from attachments where user_id = ? and turn_id = ? order by idx asc").all(userId, turnId) as AttachmentRow[];
}

export function attachmentSummaryByTurn(userId: string, conversationId: string) {
  const rows = db
    .prepare("select turn_id, count(*) as n, sum(chars) as chars from attachments where user_id = ? and conversation_id = ? group by turn_id")
    .all(userId, conversationId) as Array<{ turn_id: number; n: number; chars: number }>;
  return new Map(rows.map((row) => [row.turn_id, { count: row.n, chars: row.chars }]));
}

export function conversationAttachments(userId: string, conversationId: string) {
  return db
    .prepare("select id, turn_id, idx, chars, created_at from attachments where user_id = ? and conversation_id = ? order by turn_id asc, idx asc")
    .all(userId, conversationId) as Array<Pick<AttachmentRow, "id" | "turn_id" | "idx" | "chars" | "created_at">>;
}

export function chunksOfAttachments(ids: number[]) {
  if (!ids.length) return [] as ChunkRow[];
  const marks = ids.map(() => "?").join(",");
  return db
    .prepare(
      `select c.id, c.attachment_id, c.turn_id, c.seq, c.text, a.idx, a.chars
       from attachment_chunks c join attachments a on a.id = c.attachment_id
       where c.attachment_id in (${marks}) order by c.attachment_id asc, c.seq asc`,
    )
    .all(...ids) as ChunkRow[];
}

export function searchAttachmentChunks(userId: string, conversationId: string, query: string, limit: number) {
  const q = ftsQuery(query);
  if (!q) return [] as ChunkRow[];
  return db
    .prepare(
      `select c.id, c.attachment_id, c.turn_id, c.seq, c.text, a.idx, a.chars
       from attachment_chunks_fts f
       join attachment_chunks c on c.id = f.rowid
       join attachments a on a.id = c.attachment_id
       where attachment_chunks_fts match ? and c.user_id = ? and c.conversation_id = ?
       order by bm25(attachment_chunks_fts) limit ?`,
    )
    .all(q, userId, conversationId, limit) as ChunkRow[];
}

export function firstUserTurnPreview(userId: string, conversationId: string) {
  const row = db
    .prepare("select id, substr(content, 1, 600) as head from turns where user_id = ? and conversation_id = ? and role = 'user' order by id asc limit 1")
    .get(userId, conversationId) as { id: number; head: string } | undefined;
  if (!row) return undefined;
  const has = db.prepare("select 1 from attachments where turn_id = ? limit 1").get(row.id);
  return { head: row.head, hasAttachment: Boolean(has) };
}

export function attachmentTextsByTurn(userId: string, conversationId: string) {
  const rows = db
    .prepare("select turn_id, text from attachments where user_id = ? and conversation_id = ? order by turn_id asc, idx asc")
    .all(userId, conversationId) as Array<{ turn_id: number; text: string }>;
  const map = new Map<number, string[]>();
  for (const row of rows) map.set(row.turn_id, [...(map.get(row.turn_id) ?? []), row.text]);
  return map;
}
