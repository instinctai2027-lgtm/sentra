import { PGlite } from "@electric-sql/pglite";
import { createHash, randomUUID } from "node:crypto";

const db = new PGlite("/workspace/study-lockdown/.pglite-data");
const q = async (sql, params = []) => (await db.query(sql, params)).rows;
const hash = (v) => createHash("sha256").update(v).digest("hex");

let [user] = await q("select id from users order by created_at limit 1");
if (!user) {
  [user] = await q(
    "insert into users (email, password_hash) values ('local-dev@study-lockdown.invalid','x') returning id",
  );
}
const userId = user.id;

await q("delete from curriculum_documents where source_sha256 = $1", ["d".repeat(64)]);
await q("delete from study_sessions where user_id = $1", [userId]);
await q("delete from events where user_id = $1 and kind like 'agent.%'", [userId]);
const [doc] = await q(
  `insert into curriculum_documents (user_id, subject, academic_year, source_filename, source_sha256, page_count, status)
   values ($1,'Programming','2026-2027','prog.pdf',$2,120,'draft') returning id`,
  [userId, "d".repeat(64)],
);
const units = [];
const titles = ["1.1 Variables", "1.2 Loops", "1.3 Functions", "1.4 Files"];
for (let i = 0; i < titles.length; i += 1) {
  const [u] = await q(
    `insert into curriculum_units (user_id, document_id, kind, title, ordinal, page_start, page_end)
     values ($1,$2,'lesson',$3,$4,$5,$6) returning id`,
    [userId, doc.id, titles[i], i + 1, 10 + i * 10, 19 + i * 10],
  );
  units.push(u.id);
}
await q("insert into mastery (user_id, unit_id, score, attempts, correct) values ($1,$2,90,4,4)", [userId, units[0]]);
await q("insert into mastery (user_id, unit_id, score, attempts, correct) values ($1,$2,25,4,1)", [userId, units[1]]);

const [attempt] = await q(
  "insert into exam_attempts (user_id, score, passed, kind) values ($1,55,false,'daily') returning id",
  [userId],
);
const [question] = await q(
  `insert into questions (user_id, unit_id, kind, prompt, options, verified)
   values ($1,$2,'mcq','What does a while loop check before each pass?',$3,true) returning id`,
  [userId, units[1], JSON.stringify([
    { id: "a", text: "the condition", correct: true },
    { id: "b", text: "the counter" },
  ])],
);
for (let i = 0; i < 2; i += 1) {
  await q(
    "insert into question_responses (user_id, attempt_id, question_id, correct) values ($1,$2,$3,false)",
    [userId, attempt.id, question.id],
  );
}
await q("insert into study_sessions (user_id, category, status, enforced_seconds) values ($1,'Programming','completed',1800)", [userId]);
await q("insert into study_sessions (user_id, category, status, enforced_seconds) values ($1,'Programming','completed',600)", [userId]);
await q("insert into events (user_id, kind, severity, message) values ($1,'agent.exam.ai_attempt','warn','AI request refused during an exam')", [userId]);

const secret = randomUUID();
const [session] = await q(
  "insert into auth_sessions (user_id, token_hash, expires_at) values ($1,$2, now() + interval '2 days') returning id",
  [userId, hash(secret)],
);
console.log(`COOKIE=sl_session=${session.id}.${secret}`);
await db.close();
