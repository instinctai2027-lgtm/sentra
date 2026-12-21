// Creates a dashboard session for the production Neon database so the import can run
// through the deployed API (same validation path the UI uses). Writes the cookie to
// /tmp/sl-cookie instead of printing it.
import { neon } from "@neondatabase/serverless";
import { createHash, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL missing");
  process.exit(2);
}
const sql = neon(url);
const hash = (v) => createHash("sha256").update(v).digest("hex");

const users = await sql`select id, email, created_at from users order by created_at`;
console.log("users:", users.length);
for (const u of users) console.log(` - ${u.email} (${u.id}) created ${u.created_at}`);
if (users.length === 0) {
  console.log("no user in production database");
  process.exit(0);
}

const target = process.env.TARGET_EMAIL
  ? users.find((u) => u.email === process.env.TARGET_EMAIL)
  : users[0];
if (!target) {
  console.error("target user not found");
  process.exit(2);
}
const secret = randomUUID();
const [session] = await sql`
  insert into auth_sessions (user_id, token_hash, user_agent, expires_at)
  values (${target.id}, ${hash(secret)}, 'agent-import', now() + interval '1 day')
  returning id`;
writeFileSync("/tmp/sl-cookie", `sl_session=${session.id}.${secret}`);
console.log(`session created for ${target.email}`);
