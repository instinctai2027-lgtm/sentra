import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { getDb } from "../src/lib/db";
import { importOutline, validateOutline } from "../src/lib/curriculum";

const paths = process.argv.slice(2);
if (paths.length === 0) {
  console.error("usage: tsx tools/import_outline.mts <outline.json> [...]");
  process.exit(2);
}

const db = await getDb();
const existing = await db.execute(sql`select id from users order by created_at limit 1`);
const rows = (existing as unknown as { rows: { id: string }[] }).rows ?? [];
let userId = rows[0]?.id;
if (!userId) {
  const created = await db.execute(
    sql`insert into users (email, password_hash) values ('local-dev@study-lockdown.invalid', 'x') returning id`,
  );
  userId = (created as unknown as { rows: { id: string }[] }).rows[0].id;
  console.log("created local dev user");
}

for (const path of paths) {
  const outline = validateOutline(JSON.parse(readFileSync(path, "utf8")));
  const result = await importOutline(db, userId, outline);
  console.log(
    `${path}: duplicate=${result.duplicate} documentId=${result.documentId} unitsCreated=${result.unitsCreated}`,
  );
}
