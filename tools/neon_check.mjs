import { neon } from "@neondatabase/serverless";

const sql = neon(process.env.DATABASE_URL);
const docs = await sql`
  select d.subject, d.source_filename, d.academic_year,
         (select count(*) from curriculum_units u where u.document_id = d.id)::int as units
  from curriculum_documents d order by d.subject, d.source_filename`;
let total = 0;
for (const d of docs) {
  total += d.units;
  console.log(`${d.subject} | ${d.source_filename} | ${d.units} units`);
}
console.log(`documents: ${docs.length}, units: ${total}`);
const review = await sql`select count(*)::int as n from curriculum_units where needs_review = true`;
console.log(`needs_review: ${review[0].n}`);
const users = await sql`select count(*)::int as n from users`;
console.log(`users: ${users[0].n}`);
const files = await sql`select count(*)::int as n from study_files`;
console.log(`study_files: ${files[0].n}`);
const sessions = await sql`select count(*)::int as n from study_sessions`;
console.log(`sessions: ${sessions[0].n}`);
