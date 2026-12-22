import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { getDb } from "../src/lib/db";
import { importOutline, validateOutline } from "../src/lib/curriculum";

// Usage: tsx tools/import_outline_for_user.mts <email> <outline.json> [...]
// Writes only to the account named by <email>, and asserts that account before writing.
const [email, ...paths] = process.argv.slice(2);
if (!email || paths.length === 0) {
  console.error("usage: tsx tools/import_outline_for_user.mts <email> <outline.json> [...]");
  process.exit(2);
}
const db = await getDb();
const found = await db.execute(sql`select id, email from users where lower(email) = lower(${email})`);
const rows = (found as unknown as { rows: { id: string; email: string }[] }).rows ?? [];
if (rows.length !== 1) {
  console.error(`refusing to write: expected exactly 1 account for ${email}, found ${rows.length}`);
  process.exit(3);
}
const userId = rows[0]!.id;
if (rows[0]!.email.toLowerCase() !== email.toLowerCase()) {
  console.error(`refusing to write: resolved email ${rows[0]!.email} does not match ${email}`);
  process.exit(4);
}
console.log(`target account: ${rows[0]!.email} (${userId})`);
for (const path of paths) {
  const raw = JSON.parse(readFileSync(path, "utf8")) as { units?: { kind?: string }[] };
  const KIND_MAP: Record<string, string> = { section: "chapter", module: "unit", topic: "subtopic", part: "chapter", chapter: "chapter", unit: "unit", lesson: "lesson", subtopic: "subtopic" };
  for (const u of raw.units ?? []) {
    const k = String(u.kind ?? "lesson").toLowerCase();
    u.kind = KIND_MAP[k] ?? "lesson";
  }
  const outline = validateOutline(raw);
  const result = await importOutline(db, userId, outline);
  console.log(`${path}: duplicate=${result.duplicate} documentId=${result.documentId} unitsCreated=${result.unitsCreated}`);
}
