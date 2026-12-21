import { eq } from "drizzle-orm";
import { curriculumDocuments } from "@/db/schema";
import type { Db } from "./db";

/** Subjects that actually have curriculum behind them, in a stable order. */
export async function listSubjects(db: Db, userId: string): Promise<string[]> {
  const rows = await db
    .select({ subject: curriculumDocuments.subject })
    .from(curriculumDocuments)
    .where(eq(curriculumDocuments.userId, userId));
  return [...new Set(rows.map((row) => row.subject))].sort();
}
