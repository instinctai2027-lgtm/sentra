import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@/db/schema";
import { applyDdl, type Db } from "@/lib/db";
import { planComprehensive, startComprehensive, submitComprehensive } from "@/lib/exams-comprehensive";

let db: Db;
let userId: string;
let unitIds: string[] = [];

const START = "2026-09-06";

beforeAll(async () => {
  const client = new PGlite();
  db = drizzle(client, { schema }) as unknown as Db;
  await applyDdl(db);
});

beforeEach(async () => {
  await db.delete(schema.questionResponses);
  await db.delete(schema.questions);
  await db.delete(schema.curriculumUnits);
  await db.delete(schema.curriculumDocuments);
  await db.delete(schema.examAttempts);
  const [user] = await db
    .insert(schema.users)
    .values({ email: `c${Date.now()}@y.co`, passwordHash: "x" })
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
      sourceSha256: "b".repeat(64),
      pageCount: 100,
    })
    .returning();

  const created = await db
    .insert(schema.curriculumUnits)
    .values([
      { userId, documentId: document!.id, kind: "chapter", title: "مصر بين الماضي والحاضر", ordinal: 1, pageStart: 4, pageEnd: 54 },
      { userId, documentId: document!.id, kind: "lesson", title: "بناء الدولة المصرية", ordinal: 2, pageStart: 9, pageEnd: 20 },
      { userId, documentId: document!.id, kind: "lesson", title: "الدولة المصرية القديمة", ordinal: 3, pageStart: 21, pageEnd: 30 },
      { userId, documentId: document!.id, kind: "lesson", title: "التحولات الكبرى", ordinal: 4, pageStart: 31, pageEnd: 40 },
    ])
    .returning();
  unitIds = created.map((row) => row.id);

  await db.insert(schema.questions).values(
    unitIds.slice(1).map((unitId, index) => ({
      userId,
      unitId,
      kind: "mcq",
      prompt: `سؤال ${index + 1}`,
      options: [
        { id: "a", text: "صح", correct: true },
        { id: "b", text: "غلط", correct: false },
      ],
      answer: "a",
      explanation: "لأن ده الصح",
      difficulty: 2,
      verified: true,
      sourcePage: 10 + index,
    })),
  );
});

function baseInput(today: string) {
  return {
    subject: "History",
    academicYear: "2026-2027",
    startDate: START,
    today,
  };
}

describe("comprehensive exams", () => {
  it("refuses to start without the preview the student has seen", async () => {
    await expect(startComprehensive(db, userId, baseInput("2026-09-20"))).rejects.toThrow(/preview_required/);
  });

  it("covers only the weeks that have elapsed, not the whole book", async () => {
    const preview = await planComprehensive(db, userId, baseInput("2026-09-13"));
    expect(preview.coverage.scope).toBe("term");
    expect(preview.coverage.throughWeek).toBe(1);
    expect(preview.coverage.lessonCount).toBe(2);
    expect(preview.coverage.units.map((unit) => unit.title)).toEqual([
      "بناء الدولة المصرية",
      "الدولة المصرية القديمة",
    ]);
  });

  it("states its own duration and pass mark", async () => {
    const preview = await planComprehensive(db, userId, { ...baseInput("2026-09-20"), durationMinutes: 120, passMark: 70 });
    expect(preview.durationMinutes).toBe(120);
    expect(preview.passMark).toBe(70);
    const started = await startComprehensive(db, userId, {
      ...baseInput("2026-09-20"),
      durationMinutes: 120,
      passMark: 70,
      confirmedToken: preview.coverageToken,
    });
    expect(started.durationMinutes).toBe(120);
    expect(started.passMark).toBe(70);
    expect(started.coverage.lessonCount).toBeGreaterThan(0);
  });

  it("starts only with the matching token and keeps the coverage with the attempt", async () => {
    const preview = await planComprehensive(db, userId, baseInput("2026-09-20"));
    const started = await startComprehensive(db, userId, {
      ...baseInput("2026-09-20"),
      confirmedToken: preview.coverageToken,
    });
    expect(started.questions.length).toBeGreaterThan(0);
    const [attempt] = await db.select().from(schema.examAttempts);
    expect(attempt?.kind).toBe("comprehensive");
    expect((attempt?.coverage as { lessonCount: number }).lessonCount).toBe(preview.coverage.lessonCount);
  });

  it("grades with its own pass mark and reports the coverage on the result", async () => {
    const preview = await planComprehensive(db, userId, { ...baseInput("2026-09-20"), passMark: 70 });
    const started = await startComprehensive(db, userId, {
      ...baseInput("2026-09-20"),
      passMark: 70,
      confirmedToken: preview.coverageToken,
    });
    const answers = started.questions.map((question) => ({ questionId: question.id, optionId: "a" }));
    const result = await submitComprehensive(db, userId, { attemptId: started.attemptId, answers });
    expect(result.score).toBe(100);
    expect(result.passed).toBe(true);
    expect(result.passMark).toBe(70);
    expect(result.coverage?.subject).toBe("History");
  });

  it("does not let a daily attempt be graded as a comprehensive one", async () => {
    const [daily] = await db
      .insert(schema.examAttempts)
      .values({ userId, score: 0, passed: false, kind: "daily" })
      .returning();
    await expect(
      submitComprehensive(db, userId, { attemptId: daily!.id, answers: [] }),
    ).rejects.toThrow(/not_a_comprehensive_exam/);
  });
});
