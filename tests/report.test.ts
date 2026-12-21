import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@/db/schema";
import { applyDdl, type Db } from "@/lib/db";
import { buildPostExamReport, buildStudyReport } from "@/lib/report";

let db: Db;
let userId: string;
let strongUnitId: string;
let weakUnitId: string;
let untouchedUnitId: string;

async function seedQuestion(unitId: string, prompt: string) {
  const [row] = await db
    .insert(schema.questions)
    .values({
      userId,
      unitId,
      kind: "mcq",
      prompt,
      options: [
        { id: "a", text: "right", correct: true },
        { id: "b", text: "wrong" },
      ],
      verified: true,
    })
    .returning();
  return row!;
}

async function seedAttempt(overrides: Partial<typeof schema.examAttempts.$inferInsert> = {}) {
  const [row] = await db
    .insert(schema.examAttempts)
    .values({ userId, score: 60, passed: false, kind: "daily", ...overrides })
    .returning();
  return row!;
}

let client: PGlite;

beforeAll(() => {
  // One PGlite for the whole file: a fresh instance per test exhausts the worker.
  client = new PGlite();
});

beforeEach(async () => {
  await client.exec("drop schema public cascade; create schema public;");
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
      sourceSha256: "c".repeat(64),
    })
    .returning();
  const units = await db
    .insert(schema.curriculumUnits)
    .values([
      { userId, documentId: doc!.id, kind: "lesson", title: "1.1 Strong lesson", ordinal: 1 },
      { userId, documentId: doc!.id, kind: "lesson", title: "1.2 Weak lesson", ordinal: 2 },
      { userId, documentId: doc!.id, kind: "lesson", title: "1.3 Untouched lesson", ordinal: 3 },
    ])
    .returning();
  strongUnitId = units[0]!.id;
  weakUnitId = units[1]!.id;
  untouchedUnitId = units[2]!.id;
});

describe("study report", () => {
  it("says plainly when there is nothing recorded yet", async () => {
    const report = await buildStudyReport(db, userId, { subject: "Programming" });
    expect(report.weak).toHaveLength(0);
    expect(report.strong).toHaveLength(0);
    expect(report.notEnoughData.length).toBeGreaterThanOrEqual(2);
    expect(report.evidence).toEqual({ attempts: 0, questionsAnswered: 0, sessions: 0 });
  });

  it("separates weak from strong with the evidence behind each", async () => {
    await db.insert(schema.mastery).values([
      { userId, unitId: strongUnitId, score: 90, attempts: 4, correct: 4 },
      { userId, unitId: weakUnitId, score: 25, attempts: 4, correct: 1 },
    ]);
    await seedAttempt();

    const report = await buildStudyReport(db, userId, { subject: "Programming" });
    expect(report.strong.map((item) => item.title)).toEqual(["1.1 Strong lesson"]);
    expect(report.strong[0]!.correct).toBe(4);
    expect(report.weak.map((item) => item.title)).toEqual(["1.2 Weak lesson"]);
    expect(report.weak[0]!.accuracy).toBe(0.25);
  });

  it("never calls a lesson strong or weak on a single attempt", async () => {
    await db.insert(schema.mastery).values([
      { userId, unitId: strongUnitId, score: 100, attempts: 1, correct: 1 },
      { userId, unitId: weakUnitId, score: 0, attempts: 1, correct: 0 },
    ]);
    await seedAttempt();
    const report = await buildStudyReport(db, userId, { subject: "Programming" });
    expect(report.strong).toHaveLength(0);
    expect(report.weak).toHaveLength(0);
    expect(report.notEnoughData.join(" ")).toContain("٦٠%");
  });

  it("orders weak lessons by accuracy and repeats the same mistake once", async () => {
    const question = await seedQuestion(weakUnitId, "Which layer terminates TLS?");
    const attempt = await seedAttempt();
    await db.insert(schema.questionResponses).values([
      { userId, attemptId: attempt.id, questionId: question.id, correct: false },
      { userId, attemptId: attempt.id, questionId: question.id, correct: false },
    ]);
    await db.insert(schema.mastery).values([
      { userId, unitId: weakUnitId, score: 20, attempts: 5, correct: 1 },
      { userId, unitId: strongUnitId, score: 40, attempts: 5, correct: 2 },
    ]);

    const report = await buildStudyReport(db, userId, { subject: "Programming" });
    expect(report.weak[0]!.title).toBe("1.2 Weak lesson");
    expect(report.repeated).toHaveLength(1);
    expect(report.repeated[0]!.wrongTimes).toBe(2);
    expect(report.repeated[0]!.prompt).toContain("TLS");
    expect(report.nextActions[0]!.unitId).toBe(weakUnitId);
  });

  it("counts time from recorded sessions only", async () => {
    await db.insert(schema.studySessions).values([
      { userId, category: "Programming", status: "completed", enforcedSeconds: 1800 },
      { userId, category: "Programming", status: "completed", enforcedSeconds: 600 },
      { userId, category: "History", status: "completed", enforcedSeconds: 0 },
    ]);
    const report = await buildStudyReport(db, userId, { subject: "Programming" });
    const programming = report.timeBySubject.find((row) => row.subject === "Programming");
    expect(programming?.minutes).toBe(40);
    expect(report.timeBySubject.some((row) => row.subject === "History")).toBe(false);
  });

  it("projects a finish date from the lessons still ahead at school pace", async () => {
    await db.insert(schema.mastery).values({ userId, unitId: strongUnitId, score: 100, attempts: 2, correct: 2 });
    const report = await buildStudyReport(db, userId, { subject: "Programming" });
    const projection = report.projectedFinish.find((row) => row.subject === "Programming");
    expect(projection).toBeDefined();
    expect(projection!.remainingLessons).toBe(2);
    expect(projection!.weeks).toBe(2);
    expect(projection!.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("keeps another subject's lessons out of this subject's report", async () => {
    const [historyDoc] = await db
      .insert(schema.curriculumDocuments)
      .values({
        userId,
        subject: "History",
        academicYear: "2026-2027",
        sourceFilename: "history.pdf",
        sourceSha256: "h".repeat(64),
      })
      .returning();
    const [historyUnit] = await db
      .insert(schema.curriculumUnits)
      .values({ userId, documentId: historyDoc!.id, kind: "lesson", title: "Treaty of Versailles", ordinal: 1 })
      .returning();
    await db.insert(schema.mastery).values([
      { userId, unitId: weakUnitId, score: 20, attempts: 4, correct: 1 },
      { userId, unitId: historyUnit!.id, score: 10, attempts: 4, correct: 0 },
    ]);

    const programming = await buildStudyReport(db, userId, { subject: "Programming" });
    expect(programming.weak.map((row) => row.title)).toEqual(["1.2 Weak lesson"]);

    const history = await buildStudyReport(db, userId, { subject: "History" });
    expect(history.weak.map((row) => row.title)).toEqual(["Treaty of Versailles"]);
  });

  it("puts an AI request refused during an exam on the report", async () => {
    await db.insert(schema.events).values({
      userId,
      kind: "agent.exam.ai_attempt",
      severity: "warn",
      message: "AI request refused during an exam",
    });
    const report = await buildStudyReport(db, userId, { subject: "Programming" });
    expect(report.integrityEvents).toHaveLength(1);
    expect(report.integrityEvents[0]!.kind).toBe("agent.exam.ai_attempt");
  });
});

describe("post-exam report", () => {
  it("reports only what that attempt recorded", async () => {
    const session = await db
      .insert(schema.studySessions)
      .values({ userId, category: "Programming", status: "completed", enforcedSeconds: 1200 })
      .returning();
    const attempt = await seedAttempt({ sessionId: session[0]!.id, score: 50 });
    const right = await seedQuestion(strongUnitId, "right one");
    const wrong = await seedQuestion(weakUnitId, "wrong one");
    await db.insert(schema.questionResponses).values([
      { userId, attemptId: attempt.id, questionId: right.id, correct: true },
      { userId, attemptId: attempt.id, questionId: wrong.id, correct: false },
    ]);
    await db.insert(schema.events).values({
      userId,
      sessionId: session[0]!.id,
      kind: "agent.exam.ai_attempt",
      severity: "warn",
      message: "AI request refused during an exam",
    });

    const report = await buildPostExamReport(db, userId, attempt.id);
    expect(report).not.toBeNull();
    expect(report!.answered).toBe(2);
    expect(report!.missed).toBe(1);
    expect(report!.missedPrompts).toEqual(["wrong one"]);
    expect(report!.missedByUnit[0]!.unitId).toBe(weakUnitId);
    expect(report!.integrityEvents).toHaveLength(1);
  });

  it("says so instead of scoring an attempt with no recorded answers", async () => {
    const attempt = await seedAttempt();
    const report = await buildPostExamReport(db, userId, attempt.id);
    expect(report!.answered).toBe(0);
    expect(report!.noteAr).toContain("مفيش إجابات");
  });

  it("returns null for an attempt that belongs to someone else", async () => {
    const [other] = await db.insert(schema.users).values({ email: "o@f.co", passwordHash: "x" }).returning();
    const attempt = await seedAttempt({ userId: other!.id });
    expect(await buildPostExamReport(db, userId, attempt.id)).toBeNull();
  });
});
