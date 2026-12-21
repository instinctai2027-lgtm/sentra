import { and, asc, eq } from "drizzle-orm";
import { courseMapEntries, courseMaps, curriculumDocuments, curriculumUnits } from "@/db/schema";
import type { Db } from "./db";
import { HttpError } from "./api";

export type MapEntryInput = {
  unitTitle: string;
  lessonTitle?: string | null;
  examScope?: boolean;
  examWeight?: number;
  notes?: string | null;
};

export type CourseMapInput = {
  subject: string;
  academicYear: string;
  source?: "official" | "provisional";
  filename?: string | null;
  notes?: string | null;
  entries: MapEntryInput[];
};

export type MapStatus = {
  subject: string;
  academicYear: string;
  /** official = came from his course map; provisional = book order until the map arrives. */
  source: "official" | "provisional";
  entries: number;
  examScopeEntries: number;
  matched: number;
  unmatched: number;
};

const SOURCES = new Set(["official", "provisional"]);

/** Normalises a title for matching a map entry to a book unit. */
export function titleKey(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\b(unit|lesson|chapter|الوحدة|الدرس|الفصل)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function validateCourseMap(input: unknown): CourseMapInput {
  if (typeof input !== "object" || input === null) throw new HttpError(400, "map_must_be_object");
  const raw = input as Record<string, unknown>;
  const subject = String(raw.subject ?? "").trim();
  const academicYear = String(raw.academicYear ?? "").trim();
  if (!subject) throw new HttpError(400, "missing_subject");
  if (!/^\d{4}-\d{4}$/.test(academicYear)) throw new HttpError(400, "bad_academic_year");
  const source = String(raw.source ?? "provisional");
  if (!SOURCES.has(source)) throw new HttpError(400, "bad_source");
  const entriesRaw = Array.isArray(raw.entries) ? raw.entries : [];
  if (entriesRaw.length === 0) throw new HttpError(400, "no_entries");
  const entries: MapEntryInput[] = entriesRaw.slice(0, 500).map((item, index) => {
    const entry = (item ?? {}) as Record<string, unknown>;
    const unitTitle = String(entry.unitTitle ?? "").trim();
    if (!unitTitle) throw new HttpError(400, `entry_${index}_missing_unit`);
    return {
      unitTitle: unitTitle.slice(0, 300),
      lessonTitle: entry.lessonTitle ? String(entry.lessonTitle).slice(0, 300) : null,
      examScope: entry.examScope !== false,
      examWeight: Number.isFinite(Number(entry.examWeight)) ? Math.max(1, Math.min(20, Number(entry.examWeight))) : 1,
      notes: entry.notes ? String(entry.notes).slice(0, 500) : null,
    };
  });
  return {
    subject,
    academicYear,
    source: source as "official" | "provisional",
    filename: raw.filename ? String(raw.filename).slice(0, 200) : null,
    notes: raw.notes ? String(raw.notes).slice(0, 1000) : null,
    entries,
  };
}

/**
 * Stores the map for one subject and year, replacing any earlier one. Entries are
 * matched to book units where the titles line up, so the map can point at real
 * content without the caller having to know internal ids.
 */
export async function saveCourseMap(db: Db, userId: string, input: CourseMapInput): Promise<MapStatus> {
  const documents = await db
    .select({ id: curriculumDocuments.id })
    .from(curriculumDocuments)
    .where(and(eq(curriculumDocuments.userId, userId), eq(curriculumDocuments.subject, input.subject)));
  const documentIds = documents.map((row) => row.id);

  const units = documentIds.length
    ? await db.select().from(curriculumUnits).where(eq(curriculumUnits.userId, userId))
    : [];
  const byTitle = new Map<string, { id: string; documentId: string }>();
  for (const unit of units) {
    if (!documentIds.includes(unit.documentId)) continue;
    const key = titleKey(unit.title);
    if (!byTitle.has(key)) byTitle.set(key, { id: unit.id, documentId: unit.documentId });
  }

  await db
    .delete(courseMaps)
    .where(
      and(
        eq(courseMaps.userId, userId),
        eq(courseMaps.subject, input.subject),
        eq(courseMaps.academicYear, input.academicYear),
      ),
    );

  const [map] = await db
    .insert(courseMaps)
    .values({
      userId,
      subject: input.subject,
      academicYear: input.academicYear,
      source: input.source ?? "provisional",
      filename: input.filename ?? null,
      notes: input.notes ?? null,
    })
    .returning();

  let matched = 0;
  for (const [index, entry] of input.entries.entries()) {
    const key = titleKey(entry.lessonTitle ? `${entry.unitTitle} ${entry.lessonTitle}` : entry.unitTitle);
    const hit = byTitle.get(key) ?? byTitle.get(titleKey(entry.unitTitle));
    if (hit) matched += 1;
    await db.insert(courseMapEntries).values({
      mapId: map!.id,
      orderIndex: index,
      unitTitle: entry.unitTitle,
      lessonTitle: entry.lessonTitle ?? null,
      documentId: hit?.documentId ?? null,
      unitId: hit?.id ?? null,
      examScope: entry.examScope !== false,
      examWeight: entry.examWeight ?? 1,
      notes: entry.notes ?? null,
    });
  }
  return mapStatus(db, userId, input.subject, input.academicYear);
}

export async function activeMap(db: Db, userId: string, subject: string, academicYear: string) {
  const [map] = await db
    .select()
    .from(courseMaps)
    .where(
      and(
        eq(courseMaps.userId, userId),
        eq(courseMaps.subject, subject),
        eq(courseMaps.academicYear, academicYear),
      ),
    )
    .limit(1);
  return map ?? null;
}

export async function mapEntries(db: Db, mapId: string) {
  return db
    .select()
    .from(courseMapEntries)
    .where(eq(courseMapEntries.mapId, mapId))
    .orderBy(asc(courseMapEntries.orderIndex));
}

/**
 * The order the planner and the exam use. An official map wins; without one the
 * book order is returned and the caller must label it provisional.
 */
export async function orderedUnits(
  db: Db,
  userId: string,
  subject: string,
  academicYear: string,
): Promise<{ source: "official" | "provisional"; unitIds: string[]; examScope: string[] }> {
  const map = await activeMap(db, userId, subject, academicYear);
  if (map && map.source === "official") {
    const entries = await mapEntries(db, map.id);
    const unitIds = entries.map((entry) => entry.unitId).filter((id): id is string => Boolean(id));
    const examScope = entries
      .filter((entry) => entry.examScope)
      .map((entry) => entry.unitId)
      .filter((id): id is string => Boolean(id));
    if (unitIds.length > 0) {
      return { source: "official", unitIds, examScope: examScope.length ? examScope : unitIds };
    }
  }
  const documents = await db
    .select({ id: curriculumDocuments.id })
    .from(curriculumDocuments)
    .where(and(eq(curriculumDocuments.userId, userId), eq(curriculumDocuments.subject, subject)));
  const documentIds = documents.map((row) => row.id);
  const bookUnits = documentIds.length
    ? await db
        .select({ id: curriculumUnits.id, documentId: curriculumUnits.documentId })
        .from(curriculumUnits)
        .where(eq(curriculumUnits.userId, userId))
        .orderBy(asc(curriculumUnits.ordinal))
    : [];
  // The document id has to be selected to filter on it; selecting only the id was
  // dropping every unit and leaving the roadmap empty.
  const ids = bookUnits
    .filter((unit) => documentIds.includes(unit.documentId))
    .map((unit) => unit.id);
  return { source: "provisional", unitIds: ids, examScope: ids };
}

export async function mapStatus(
  db: Db,
  userId: string,
  subject: string,
  academicYear: string,
): Promise<MapStatus> {
  const map = await activeMap(db, userId, subject, academicYear);
  if (!map) {
    const fallback = await orderedUnits(db, userId, subject, academicYear);
    return {
      subject,
      academicYear,
      source: "provisional",
      entries: 0,
      examScopeEntries: 0,
      matched: 0,
      unmatched: fallback.unitIds.length,
    };
  }
  const entries = await mapEntries(db, map.id);
  const matched = entries.filter((entry) => entry.unitId).length;
  return {
    subject,
    academicYear,
    source: map.source === "official" ? "official" : "provisional",
    entries: entries.length,
    examScopeEntries: entries.filter((entry) => entry.examScope).length,
    matched,
    unmatched: entries.length - matched,
  };
}
