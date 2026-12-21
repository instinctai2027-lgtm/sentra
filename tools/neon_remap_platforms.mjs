// One-off: applies the platform mapping from src/lib/seed.ts to rows that existed
// before the four-subject model. After this, ensurePlatformSeeds keeps them in step
// on every sign-in.
import { neon } from "@neondatabase/serverless";

const sql = neon(process.env.DATABASE_URL);

const mapping = [
  ["barmagthalk.pyramitech.com", "arabic", "Arabic platform"],
  ["pyramitech.com", "arabic", "parent domain of barmagthalk"],
  ["bassthalk.com", "arabic", "Arabic centre platform (in person)"],
  ["student.sherbeniacademy.com", "history", "history platform"],
  ["fullmark-en.com", "english", "English centre platform (in person)"],
  ["progclub.eissasabry.com", "programming", "programming platform"],
  ["eissasabry.com", "programming", "programming platform parent domain"],
  ["assets.mediadelivery.net", "always", "media CDN used by the history platform"],
  ["challenges.cloudflare.com", "always", "Cloudflare bot check used by both centre logins"],
  ["fonts.googleapis.com", "always", "web fonts"],
  ["fonts.gstatic.com", "always", "web fonts"],
];

for (const [pattern, category, note] of mapping) {
  await sql`update allowlist_rules set category = ${category}, note = ${note}
            where pattern = ${pattern}`;
}

const rows = await sql`select pattern, category from allowlist_rules
  where pattern = any(${mapping.map(([pattern]) => pattern)}) order by category, pattern`;
for (const row of rows) console.log(`${row.pattern} -> ${row.category}`);
