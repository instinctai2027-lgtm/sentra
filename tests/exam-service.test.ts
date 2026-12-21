import { beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { and, eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { applyDdl, type Db } from "@/lib/db";
import { startExam, submitExam } from "@/lib/exam-service";

let db: Db;
let userId: string;
let unitId: string;
let secondUnitId: string;

async function seedQuestion(overrides: Partial<typeof schema.questions.$inferInsert> = {}) {
  const [row] = await db
    .insert(schema.questions)
    .values({
      userId,
      unitId,
      kind: "mcq",
      prompt: "What does authentication verify?",
      options: [
        { id: "a", text: "identity", correct: true },
        { id: "b", text: "bandwidth" },
      ],
      explanation: "Authentication verifies identity.",
      verified: true,
      ...overrides,
    })
    .returning();
  return row!;
}

beforeEach(async () => {
  const client = new PGlite();
  db = drizzle(client, { schema }) as unknown as Db;
  await applyDdl(db);
  const [user] = await db.insert(schema.users).values({ email: "e@f.co", passwordHash: "x" }).returning();
  userId = user!.id;
  const [doc] = await db
    .insert(schema.curriculumDocuments)
    .values({
      userId,
      subject: "Programming",
      academicYear: "2026-2027",
      sourceFilename: "book.pdf",
      sourceSha256: "b".repeat(64),
    })
    .returning();
  const units = await db
    .insert(schema.curriculumUnits)
    .values([
      { userId, documentId: doc!.id, kind: "lesson", title: "2.1 Authentication", ordinal: 1 },
      { userId, documentId: doc!.id, kind: "lesson", title: "2.2 Network security", ordinal: 2 },
    ])
    .returning();
  unitId = units[0]!.id;
  secondUnitId = units[1]!.id;
});

describe("exam delivery", () => {
  it("ships only verified questions and never the answer key", async () => {
    await seedQuestion();
    await seedQuestion({ verified: false, prompt: "unverified one" });
    const exam = await startExam(db, userId, { count: 10 });
    expect(exam.questions).toHaveLength(1);
    expect(exam.rejected.some((item) => item.reason === "unverified")).toBe(true);
    expect(JSON.stringify(exam.questions)).not.toContain('"correct"');
  });

  it("refuses when the bank has nothing usable", async () => {
    await expect(startExam(db, userId, { count: 5 })).rejects.toThrow();
  });
});

describe("grading and records", () => {
  it("grades on the server, stores the attempt and starts mastery below 100", async () => {
    const question = await seedQuestion();
    const result = await submitExam(db, userId, {
      questionIds: [question.id],
      answers: [{ questionId: question.id, optionId: "a" }],
      passScore: 80,
    });
    expect(result.score).toBe(100);
    expect(result.passed).toBe(true);

    const attempts = await db.select().from(schema.examAttempts).where(eq(schema.examAttempts.userId, userId));
    expect(attempts).toHaveLength(1);
    expect(attempts[0]!.score).toBe(100);

    const [masteryRow] = await db
      .select()
      .from(schema.mastery)
      .where(and(eq(schema.mastery.userId, userId), eq(schema.mastery.unitId, unitId)));
    expect(masteryRow!.score).toBe(30);
    expect(masteryRow!.attempts).toBe(1);
    expect(masteryRow!.nextReviewAt).not.toBeNull();
  });

  it("fails below the pass mark and reports the weak unit", async () => {
    const first = await seedQuestion();
    const second = await seedQuestion({ unitId: secondUnitId, prompt: "second" });
    const result = await submitExam(db, userId, {
      questionIds: [first.id, second.id],
      answers: [
        { questionId: first.id, optionId: "a" },
        { questionId: second.id, optionId: "b" },
      ],
      passScore: 80,
    });
    expect(result.score).toBe(50);
    expect(result.passed).toBe(false);
    expect(result.weakUnitIds).toContain(secondUnitId);
  });

  it("scores zero when the client sends no answers, and rejects unknown questions", async () => {
    const question = await seedQuestion();
    const result = await submitExam(db, userId, { questionIds: [question.id], answers: [], passScore: 80 });
    expect(result.score).toBe(0);
    expect(result.passed).toBe(false);
    await expect(
      submitExam(db, userId, { questionIds: [crypto.randomUUID()], answers: [], passScore: 80 }),
    ).rejects.toThrow();
  });
});
