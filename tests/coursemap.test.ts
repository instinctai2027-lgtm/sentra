import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@/db/schema";
import { applyDdl, type Db } from "@/lib/db";
import { mapEntries, mapStatus, orderedUnits, saveCourseMap, validateCourseMap } from "@/lib/coursemap";

let db: Db;
let userId: string;
let lessonIds: string[] = [];

beforeAll(async () => {
  const client = new PGlite();
  db = drizzle(client, { schema }) as unknown as Db;
  await applyDdl(db);
});

beforeEach(async () => {
  await db.delete(schema.courseMapEntries);
  await db.delete(schema.courseMaps);
  await db.delete(schema.curriculumUnits);
  await db.delete(schema.curriculumDocuments);
  const [user] = await db
    .insert(schema.users)
    .values({ email: `m${Date.now()}@y.co`, passwordHash: "x" })
    .returning();
  userId = user!.id;
  const [document] = await db
    .insert(schema.curriculumDocuments)
    .values({
      userId,
      subject: "History",
      academicYear: "2026-2027",
      edition: "Arabic",
      sourceFilename: "book.pdf",
      sourceSha256: "c".repeat(64),
      pageCount: 100,
    })
    .returning();
  const units = await db
    .insert(schema.curriculumUnits)
    .values([
      { userId, documentId: document!.id, kind: "lesson", title: "بناء الدولة المصرية", ordinal: 1, pageStart: 9, pageEnd: 20 },
      { userId, documentId: document!.id, kind: "lesson", title: "الدولة المصرية القديمة", ordinal: 2, pageStart: 21, pageEnd: 30 },
      { userId, documentId: document!.id, kind: "lesson", title: "التحولات الكبرى", ordinal: 3, pageStart: 31, pageEnd: 40 },
    ])
    .returning();
  lessonIds = units.map((unit) => unit.id);
});

describe("course map", () => {
  it("is provisional from the book until a map is saved", async () => {
    const status = await mapStatus(db, userId, "History", "2026-2027");
    expect(status.source).toBe("provisional");
    expect(status.entries).toBe(0);
    const order = await orderedUnits(db, userId, "History", "2026-2027");
    expect(order.source).toBe("provisional");
    expect(order.unitIds).toEqual(lessonIds);
  });

  it("keeps the order he gives it and matches entries to real lessons", async () => {
    const status = await saveCourseMap(
      db,
      userId,
      validateCourseMap({
        subject: "History",
        academicYear: "2026-2027",
        source: "official",
        entries: [
          { unitTitle: "التحولات الكبرى" },
          { unitTitle: "بناء الدولة المصرية" },
          { unitTitle: "الدولة المصرية القديمة" },
        ],
      }),
    );
    expect(status.source).toBe("official");
    expect(status.matched).toBe(3);
    const map = await orderedUnits(db, userId, "History", "2026-2027");
    expect(map.source).toBe("official");
    expect(map.unitIds).toEqual([lessonIds[2], lessonIds[0], lessonIds[1]]);
  });

  it("carries the exam scope per entry", async () => {
    await saveCourseMap(
      db,
      userId,
      validateCourseMap({
        subject: "History",
        academicYear: "2026-2027",
        source: "official",
        entries: [
          { unitTitle: "بناء الدولة المصرية", examScope: true },
          { unitTitle: "الدولة المصرية القديمة", examScope: false },
        ],
      }),
    );
    const order = await orderedUnits(db, userId, "History", "2026-2027");
    expect(order.examScope).toEqual([lessonIds[0]]);
  });

  it("re-saving replaces the previous map without losing the lesson ids", async () => {
    await saveCourseMap(db, userId, validateCourseMap({
      subject: "History", academicYear: "2026-2027", source: "provisional",
      entries: [{ unitTitle: "بناء الدولة المصرية" }],
    }));
    await saveCourseMap(db, userId, validateCourseMap({
      subject: "History", academicYear: "2026-2027", source: "official",
      entries: [{ unitTitle: "الدولة المصرية القديمة" }, { unitTitle: "بناء الدولة المصرية" }],
    }));
    const status = await mapStatus(db, userId, "History", "2026-2027");
    expect(status.source).toBe("official");
    expect(status.entries).toBe(2);
    expect(status.matched).toBe(2);
  });

  it("reports an entry that matches no lesson instead of silently dropping it", async () => {
    const status = await saveCourseMap(db, userId, validateCourseMap({
      subject: "History", academicYear: "2026-2027", source: "official",
      entries: [{ unitTitle: "بناء الدولة المصرية" }, { unitTitle: "درس مش موجود في الكتاب" }],
    }));
    expect(status.matched).toBe(1);
    expect(status.unmatched).toBe(1);
  });

  it("rejects an empty or malformed map", () => {
    expect(() => validateCourseMap({ subject: "History", academicYear: "2026-2027", entries: [] })).toThrow(/no_entries/);
    expect(() => validateCourseMap({ subject: "", academicYear: "2026-2027", entries: [{ unitTitle: "x" }] })).toThrow(/missing_subject/);
    expect(() => validateCourseMap({ subject: "History", academicYear: "26", entries: [{ unitTitle: "x" }] })).toThrow(/bad_academic_year/);
  });
});
