import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@/db/schema";
import { applyDdl, type Db } from "@/lib/db";
import {
  composePaper,
  flagQuestion,
  lessonCounts,
  markOfficial,
  selectForPaper,
} from "@/lib/exam-bank";
import { startExam } from "@/lib/exam-service";

let db: Db;
let userId: string;
let unitId: string;
let otherUnitId: string;

function question(overrides: Partial<typeof schema.questions.$inferInsert> = {}) {
  return {
    userId,
    unitId,
    kind: "mcq",
    prompt: "سؤال",
    options: [
      { id: "a", text: "صح", correct: true },
      { id: "b", text: "غلط", correct: false },
    ],
    answer: "a",
    explanation: "لأن ده الصح",
    difficulty: 2,
    verified: true,
    ...overrides,
  };
}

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
    .values({ email: `q${Date.now()}@y.co`, passwordHash: "x" })
    .returning();
  userId = user!.id;
  const [document] = await db
    .insert(schema.curriculumDocuments)
    .values({
      userId, subject: "History", academicYear: "2026-2027", edition: "Arabic",
      sourceFilename: "book.pdf", sourceSha256: "d".repeat(64), pageCount: 100,
    })
    .returning();
  const units = await db
    .insert(schema.curriculumUnits)
    .values([
      { userId, documentId: document!.id, kind: "lesson", title: "بناء الدولة المصرية", ordinal: 1, pageStart: 9, pageEnd: 20 },
      { userId, documentId: document!.id, kind: "lesson", title: "الدولة القديمة", ordinal: 2, pageStart: 21, pageEnd: 30 },
    ])
    .returning();
  unitId = units[0]!.id;
  otherUnitId = units[1]!.id;
});

describe("question bank rules", () => {
  it("uses official assessment items as the majority of a paper", async () => {
    const official = await db
      .insert(schema.questions)
      .values(Array.from({ length: 8 }, (_, index) => question({ prompt: `رسمي ${index}` })))
      .returning();
    await markOfficial(db, userId, official.map((row) => row.id), 12);
    await db.insert(schema.questions).values(
      Array.from({ length: 8 }, (_, index) => question({ prompt: `ممارسة ${index}`, origin: "generated" })),
    );

    const selection = await selectForPaper(db, userId, [unitId]);
    const paper = composePaper(selection, 10);
    expect(paper.officialCount).toBeGreaterThanOrEqual(7);
    expect(paper.practiceCount).toBeLessThanOrEqual(3);
    expect(paper.questions).toHaveLength(10);
  });

  it("never serves an item whose answer is not verified", async () => {
    await db.insert(schema.questions).values([
      question({ prompt: "بدون إجابة", verified: false }),
      question({ prompt: "بإجابة", verified: true }),
    ]);
    const selection = await selectForPaper(db, userId, [unitId]);
    const paper = composePaper(selection, 5);
    expect(paper.questions.map((q) => q.prompt)).toEqual(["بإجابة"]);
    expect(selection.awaitingReview).toBe(1);
  });

  it("never serves a question he flagged", async () => {
    const [row] = await db.insert(schema.questions).values(question({ prompt: "غامض" })).returning();
    await flagQuestion(db, userId, row!.id, "السؤال غامض");
    const selection = await selectForPaper(db, userId, [unitId]);
    expect(composePaper(selection, 5).questions).toHaveLength(0);
    expect(selection.excludedFlagged).toBe(1);
  });

  it("does not repeat a served question until the pool is used up", async () => {
    const rows = await db
      .insert(schema.questions)
      .values([question({ prompt: "أ" }), question({ prompt: "ب" })])
      .returning();
    const [attempt] = await db.insert(schema.examAttempts).values({ userId, score: 100, passed: true }).returning();
    await db.insert(schema.questionResponses).values({
      userId,
      attemptId: attempt!.id,
      questionId: rows[0]!.id,
      answer: { optionId: "a" },
      correct: true,
    });

    const selection = await selectForPaper(db, userId, [unitId]);
    expect(composePaper(selection, 5).questions.map((q) => q.prompt)).toEqual(["ب"]);
    expect(selection.poolExhausted).toBe(false);
  });

  it("says the pool is exhausted rather than inventing a question", async () => {
    const [row] = await db.insert(schema.questions).values(question({ prompt: "الوحيد" })).returning();
    const [attempt] = await db.insert(schema.examAttempts).values({ userId, score: 100, passed: true }).returning();
    await db.insert(schema.questionResponses).values({
      userId, attemptId: attempt!.id, questionId: row!.id, answer: { optionId: "a" }, correct: true,
    });
    const selection = await selectForPaper(db, userId, [unitId]);
    expect(selection.poolExhausted).toBe(true);
    expect(composePaper(selection, 5).questions.map((q) => q.prompt)).toEqual(["الوحيد"]);
  });

  it("counts per lesson: official, verified, generated, awaiting review", async () => {
    const official = await db
      .insert(schema.questions)
      .values([question({ prompt: "رسمي 1" }), question({ prompt: "رسمي 2", verified: false })])
      .returning();
    await markOfficial(db, userId, official.map((row) => row.id));
    await db.insert(schema.questions).values(question({ prompt: "مولد", origin: "generated" }));

    const [counts] = await lessonCounts(db, userId, [unitId]);
    expect(counts?.official).toBe(2);
    expect(counts?.officialVerified).toBe(1);
    expect(counts?.generated).toBe(1);
    expect(counts?.awaitingReview).toBe(1);
    expect(counts?.remaining).toBe(2);
  });

  it("keeps the daily quiz on the same rules", async () => {
    await db.insert(schema.questions).values([
      question({ prompt: "بدون إجابة", verified: false }),
      question({ prompt: "جاهز", verified: true }),
    ]);
    const exam = await startExam(db, userId, { currentUnitIds: [unitId], count: 5 });
    expect(exam.questions.map((q) => q.prompt)).toEqual(["جاهز"]);
    expect(exam.awaitingReview).toBe(1);
  });
});
