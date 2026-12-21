import { neon } from "@neondatabase/serverless";

const sql = neon(process.env.DATABASE_URL);
const wanted = [
  "barmagthalk.pyramitech.com",
  "pyramitech.com",
  "bassthalk.com",
  "student.sherbeniacademy.com",
  "fullmark-en.com",
  "progclub.eissasabry.com",
  "eissasabry.com",
  "assets.mediadelivery.net",
  "challenges.cloudflare.com",
  "fonts.googleapis.com",
];
const rows = await sql`
  select pattern, category, note from allowlist_rules
  where pattern = any(${wanted})
  order by category, pattern`;
for (const row of rows) {
  console.log(`${row.pattern} -> ${row.category} (${row.note ?? ""})`);
}
const missing = wanted.filter((pattern) => !rows.some((row) => row.pattern === pattern));
if (missing.length) console.log("not in the database:", missing.join(", "));
