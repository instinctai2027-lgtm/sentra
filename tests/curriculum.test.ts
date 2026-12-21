import { beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@/db/schema";
import { applyDdl, type Db } from "@/lib/db";
import { importOutline, listCurriculum, validateOutline } from "@/lib/curriculum";

let db: Db;
let userId: string;

const outline = {
  subject: "Programming and Artificial Intelligence",
  academicYear: "2026-2027",
  edition: "official",
  sourceFilename: "book.pdf",
  sourceSha256: "a".repeat(64),
  pageCount: 120,
  units: [
    { kind: "chapter", title: "Information Technology and Society", level: 1, ordinal: 1, page_start: 1, page_end: 10, objectives: ["Describe IT"], confidence: 0.7 },
    { kind: "lesson", title: "Digital citizenship", level: 2, ordinal: 2, page_start: 3, page_end: 5, body: "text", confidence: 0.45 },
    { kind: "lesson", title: "Data privacy", level: 2, ordinal: 3, page_start: 6, page_end: 10, body: "text", confidence: 0.45 },
  ],
};

beforeEach(async () => {
  const client = new PGlite();
  db = drizzle(client, { schema }) as unknown as Db;
  await applyDdl(db);
  const [user] = await db.insert(schema.users).values({ email: "x@y.co", passwordHash: "x" }).returning();
  userId = user!.id;
});

describe("outline validation", () => {
  it("accepts a well-formed outline and forces review", () => {
    const parsed = validateOutline(outline);
    expect(parsed.units).toHaveLength(3);
    expect(parsed.units.every((unit) => unit.needs_review)).toBe(true);
  });

  it("rejects junk instead of storing it", () => {
    expect(() => validateOutline({ ...outline, sourceSha256: "nope" })).toThrow();
    expect(() => validateOutline({ ...outline, academicYear: "2026" })).toThrow();
    expect(() => validateOutline({ ...outline, units: [] })).toThrow();
    expect(() => validateOutline({ ...outline, units: [{ kind: "slide", title: "x" }] })).toThrow();
  });
});

describe("import", () => {
  it("stores the tree with parent links and review flags", async () => {
    const result = await importOutline(db, userId, validateOutline(outline));
    expect(result.unitsCreated).toBe(3);
    const { documents, units } = await listCurriculum(db, userId);
    expect(documents).toHaveLength(1);
    expect(units).toHaveLength(3);
    const chapter = units.find((unit) => unit.kind === "chapter")!;
    const lessons = units.filter((unit) => unit.kind === "lesson");
    expect(lessons.every((lesson) => lesson.parentId === chapter.id)).toBe(true);
    expect(units.every((unit) => unit.needsReview)).toBe(true);
    expect(chapter.objectives).toEqual(["Describe IT"]);
  });

  it("treats the same source file as a duplicate", async () => {
    await importOutline(db, userId, validateOutline(outline));
    const again = await importOutline(db, userId, validateOutline(outline));
    expect(again.duplicate).toBe(true);
    expect(again.unitsCreated).toBe(0);
    const { documents } = await listCurriculum(db, userId);
    expect(documents).toHaveLength(1);
  });
});
