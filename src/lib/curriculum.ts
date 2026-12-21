import { and, asc, eq, inArray } from "drizzle-orm";
import { curriculumDocuments, curriculumUnits } from "@/db/schema";
import type { Db } from "./db";
import { HttpError } from "./api";

export type OutlineUnit = {
  kind: "chapter" | "unit" | "lesson" | "subtopic";
  title: string;
  level: number;
  ordinal: number;
  page_start: number;
  page_end: number;
  body?: string;
  objectives?: string[];
  confidence?: number;
  needs_review?: boolean;
};

export type Outline = {
  subject: string;
  academicYear: string;
  edition?: string | null;
  sourceFilename: string;
  sourceSha256: string;
  pageCount: number;
  units: OutlineUnit[];
  warnings?: string[];
};

const KINDS = new Set(["chapter", "unit", "lesson", "subtopic"]);

/** Validates an outline produced by tools/curriculum_ingest.py before it reaches the DB. */
export function validateOutline(input: unknown): Outline {
  if (typeof input !== "object" || input === null) throw new HttpError(400, "outline_must_be_object");
  const raw = input as Record<string, unknown>;
  const subject = String(raw.subject ?? "").trim();
  const academicYear = String(raw.academicYear ?? "").trim();
  const sourceFilename = String(raw.sourceFilename ?? "").trim();
  const sourceSha256 = String(raw.sourceSha256 ?? "").trim();
  if (!subject) throw new HttpError(400, "missing_subject");
  if (!/^\d{4}-\d{4}$/.test(academicYear)) throw new HttpError(400, "bad_academic_year");
  if (!sourceFilename) throw new HttpError(400, "missing_source_filename");
  if (!/^[0-9a-f]{64}$/i.test(sourceSha256)) throw new HttpError(400, "bad_source_hash");
  if (!Array.isArray(raw.units) || raw.units.length === 0) throw new HttpError(400, "no_units");

  const units: OutlineUnit[] = raw.units.slice(0, 2000).map((item, index) => {
    const unit = (item ?? {}) as Record<string, unknown>;
    const kind = String(unit.kind ?? "lesson");
    if (!KINDS.has(kind)) throw new HttpError(400, `unit_${index}_bad_kind`);
    const title = String(unit.title ?? "").trim();
    if (!title) throw new HttpError(400, `unit_${index}_missing_title`);
    const pageStart = Number(unit.page_start ?? 0);
    const pageEnd = Number(unit.page_end ?? pageStart);
    if (!Number.isFinite(pageStart) || pageStart < 0) throw new HttpError(400, `unit_${index}_bad_page`);
    return {
      kind: kind as OutlineUnit["kind"],
      title: title.slice(0, 300),
      level: Math.max(1, Math.min(4, Number(unit.level ?? 1))),
      ordinal: Number.isFinite(Number(unit.ordinal)) ? Number(unit.ordinal) : index + 1,
      page_start: pageStart,
      page_end: Math.max(pageStart, pageEnd),
      body: typeof unit.body === "string" ? unit.body.slice(0, 40_000) : "",
      objectives: Array.isArray(unit.objectives)
        ? unit.objectives.filter((value): value is string => typeof value === "string").slice(0, 40)
        : [],
      confidence: typeof unit.confidence === "number" ? unit.confidence : 0.5,
      needs_review: true,
    };
  });
  return {
    subject: subject.slice(0, 120),
    academicYear,
    edition: typeof raw.edition === "string" ? raw.edition.slice(0, 120) : null,
    sourceFilename: sourceFilename.slice(0, 200),
    sourceSha256: sourceSha256.toLowerCase(),
    pageCount: Math.max(0, Number(raw.pageCount ?? 0)),
    units,
    warnings: Array.isArray(raw.warnings) ? raw.warnings.filter((w): w is string => typeof w === "string") : [],
  };
}

export type ImportResult = { documentId: string; unitsCreated: number; duplicate: boolean };

export async function importOutline(db: Db, userId: string, outline: Outline): Promise<ImportResult> {
  const existing = await db
    .select({ id: curriculumDocuments.id })
    .from(curriculumDocuments)
    .where(and(eq(curriculumDocuments.userId, userId), eq(curriculumDocuments.sourceSha256, outline.sourceSha256)))
    .limit(1);
  if (existing.length > 0) {
    return { documentId: existing[0]!.id, unitsCreated: 0, duplicate: true };
  }

  const [document] = await db
    .insert(curriculumDocuments)
    .values({
      userId,
      subject: outline.subject,
      academicYear: outline.academicYear,
      edition: outline.edition ?? null,
      sourceFilename: outline.sourceFilename,
      sourceSha256: outline.sourceSha256,
      pageCount: outline.pageCount,
      status: "draft",
    })
    .returning();

  // Build the tree from levels: a level-2 unit belongs to the nearest preceding level-1.
  const stack: { id: string; level: number }[] = [];
  const rows: (typeof curriculumUnits.$inferInsert)[] = [];

  for (const unit of outline.units) {
    while (stack.length > 0 && stack[stack.length - 1]!.level >= unit.level) stack.pop();
    const parentId = stack[stack.length - 1]?.id ?? null;
    const id = crypto.randomUUID();
    rows.push({
      id,
      userId,
      documentId: document!.id,
      parentId,
      kind: unit.kind,
      title: unit.title,
      ordinal: unit.ordinal,
      pageStart: unit.page_start,
      pageEnd: unit.page_end,
      objectives: unit.objectives ?? [],
      body: unit.body ?? "",
      confidence: String(unit.confidence ?? 0.5),
      needsReview: true,
    });
    stack.push({ id, level: unit.level });
  }

  await db.insert(curriculumUnits).values(rows);
  return { documentId: document!.id, unitsCreated: rows.length, duplicate: false };
}

export async function listCurriculum(db: Db, userId: string) {
  const documents = await db
    .select()
    .from(curriculumDocuments)
    .where(eq(curriculumDocuments.userId, userId))
    .orderBy(asc(curriculumDocuments.createdAt));
  if (documents.length === 0) return { documents: [], units: [] };
  const units = await db
    .select()
    .from(curriculumUnits)
    .where(
      and(
        eq(curriculumUnits.userId, userId),
        inArray(
          curriculumUnits.documentId,
          documents.map((document) => document.id),
        ),
      ),
    )
    .orderBy(asc(curriculumUnits.ordinal));
  return { documents, units };
}

/** Only reviewed units may generate graded questions or appear in a gating exam. */
export async function reviewableUnits(db: Db, userId: string) {
  return db
    .select()
    .from(curriculumUnits)
    .where(and(eq(curriculumUnits.userId, userId), eq(curriculumUnits.needsReview, false)))
    .orderBy(asc(curriculumUnits.ordinal));
}
