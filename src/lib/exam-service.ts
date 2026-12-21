import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { examAttempts, mastery, questionResponses, questions } from "@/db/schema";
import type { Db } from "./db";
import { HttpError } from "./api";
import { composePaper, selectForPaper } from "./exam-bank";
import { buildExam, gradeExam, type Answer, type Question } from "./exam";

export type PublicQuestion = {
  id: string;
  unitId: string;
  kind: string;
  prompt: string;
  options: { id: string; text: string }[];
  difficulty: number;
  section: "current" | "previous" | "weak";
};

export function toQuestion(row: typeof questions.$inferSelect): Question {
  return {
    id: row.id,
    unitId: row.unitId ?? "unassigned",
    kind: row.kind as Question["kind"],
    prompt: row.prompt,
    options: row.options ?? [],
    answer: row.answer ?? undefined,
    explanation: row.explanation ?? "",
    difficulty: row.difficulty,
    verified: row.verified,
    sourcePage: row.sourcePage,
  };
}

/** Never returns the answer key: the client only ever sees options. */
export async function startExam(
  db: Db,
  userId: string,
  input: { count?: number; currentUnitIds?: string[]; previousUnitIds?: string[]; weakUnitIds?: string[]; seed?: number },
): Promise<{
  questions: PublicQuestion[];
  rejected: { id: string; reason: string }[];
  poolExhausted: boolean;
  officialCount: number;
  practiceCount: number;
  awaitingReview: number;
}> {
  // Every paper goes through the same selection rules: reference-only items from the
  // ministry assessment book are never served, a flagged item is never served, and a
  // question he has already seen waits until that lesson's pool is genuinely used up.
  const scope = Array.from(
    new Set([
      ...(input.currentUnitIds ?? []),
      ...(input.previousUnitIds ?? []),
      ...(input.weakUnitIds ?? []),
    ]),
  );
  let selection = scope.length ? await selectForPaper(db, userId, scope) : null;
  if (!selection) {
    const all = await db.select({ unitId: questions.unitId }).from(questions).where(eq(questions.userId, userId));
    if (all.length === 0) throw new HttpError(409, "no_questions");
    const units = Array.from(new Set(all.map((row) => row.unitId).filter((id): id is string => Boolean(id))));
    selection = await selectForPaper(db, userId, units);
  }
  // The client is told why an item was held back, so a missing question is never a mystery.
  const held = await db
    .select({ id: questions.id, verified: questions.verified, flagged: questions.flagged })
    .from(questions)
    .where(and(eq(questions.userId, userId), eq(questions.verified, false)));
  const composed = composePaper(selection, Math.min(50, Math.max(1, input.count ?? 20)));
  if (composed.questions.length === 0) throw new HttpError(409, "no_verified_questions");

  const exam = buildExam({
    questions: composed.questions,
    currentUnitIds: input.currentUnitIds ?? [],
    previousUnitIds: input.previousUnitIds ?? [],
    weakUnitIds: input.weakUnitIds ?? [],
    count: Math.min(50, Math.max(1, input.count ?? 20)),
    seed: input.seed,
  });
  if (exam.questions.length === 0) throw new HttpError(409, "no_verified_questions");
  return {
    questions: exam.questions.map((question) => ({
      id: question.id,
      unitId: question.unitId,
      kind: question.kind,
      prompt: question.prompt,
      options: question.shuffledOptions.map((option) => ({ id: option.id, text: option.text })),
      difficulty: question.difficulty,
      section: question.section,
    })),
    rejected: [
      ...exam.rejected,
      ...held.map((row) => ({ id: row.id, reason: row.flagged ? "flagged" : "unverified" })),
    ],
    poolExhausted: selection.poolExhausted,
    officialCount: composed.officialCount,
    practiceCount: composed.practiceCount,
    awaitingReview: selection.awaitingReview,
  };
}

export type SubmitResult = {
  attemptId: string;
  score: number;
  passed: boolean;
  weakUnitIds: string[];
  graded: { questionId: string; correct: boolean; expected: string; given: string; explanation: string }[];
};

/**
 * Grades on the server from the stored question bank. The client cannot report
 * its own score: it only sends which options it picked.
 */
export async function submitExam(
  db: Db,
  userId: string,
  input: { questionIds: string[]; answers: Answer[]; sessionId?: string | null; passScore?: number },
): Promise<SubmitResult> {
  const ids = input.questionIds.slice(0, 50);
  if (ids.length === 0) throw new HttpError(400, "no_questions_submitted");
  const rows = await db
    .select()
    .from(questions)
    .where(and(eq(questions.userId, userId), inArray(questions.id, ids)));
  if (rows.length !== ids.length) throw new HttpError(400, "unknown_question");

  const ordered = ids.map((id) => rows.find((row) => row.id === id)!).map(toQuestion);
  const exam = {
    questions: ordered.map((question) => ({ ...question, section: "current" as const, shuffledOptions: question.options })),
    split: { current: 100, previous: 0, weak: 0 },
    rejected: [],
  };
  const result = gradeExam(exam, input.answers, input.passScore ?? 80);

  const [attempt] = await db
    .insert(examAttempts)
    .values({
      userId,
      sessionId: input.sessionId ?? null,
      score: result.score,
      passed: result.passed,
      answers: { answers: input.answers, weakUnitIds: result.weakUnitIds },
    })
    .returning();

  if (result.graded.length > 0) {
    await db.insert(questionResponses).values(
      result.graded.map((item) => ({
        userId,
        attemptId: attempt!.id,
        questionId: item.questionId,
        answer: { given: item.given },
        correct: item.correct,
      })),
    );
  }
  await updateMastery(db, userId, result.graded.map((item) => ({ unitId: item.unitId, correct: item.correct })));

  return {
    attemptId: attempt!.id,
    score: result.score,
    passed: result.passed,
    weakUnitIds: result.weakUnitIds,
    graded: result.graded.map((item) => ({
      questionId: item.questionId,
      correct: item.correct,
      expected: item.expected,
      given: item.given,
      explanation: item.explanation,
    })),
  };
}

/**
 * Mastery is a slow moving average, so one lucky test cannot mark a lesson as
 * mastered; the review interval widens only as the score climbs.
 */
export async function updateMastery(
  db: Db,
  userId: string,
  results: { unitId: string; correct: boolean }[],
): Promise<void> {
  const byUnit = new Map<string, { correct: number; total: number }>();
  for (const item of results) {
    if (item.unitId === "unassigned") continue;
    const entry = byUnit.get(item.unitId) ?? { correct: 0, total: 0 };
    entry.total += 1;
    if (item.correct) entry.correct += 1;
    byUnit.set(item.unitId, entry);
  }
  for (const [unitId, entry] of byUnit) {
    const percent = Math.round((entry.correct / entry.total) * 100);
    const [existing] = await db
      .select()
      .from(mastery)
      .where(and(eq(mastery.userId, userId), eq(mastery.unitId, unitId)))
      .limit(1);
    const score = Math.round((existing?.score ?? 0) * 0.7 + percent * 0.3);
    const intervalDays = score < 60 ? 1 : score < 80 ? 3 : score < 90 ? 7 : 21;
    const nextReviewAt = new Date(Date.now() + intervalDays * 86_400_000);
    await db
      .insert(mastery)
      .values({
        userId,
        unitId,
        score,
        attempts: (existing?.attempts ?? 0) + entry.total,
        correct: (existing?.correct ?? 0) + entry.correct,
        lastSeenAt: new Date(),
        nextReviewAt,
      })
      .onConflictDoUpdate({
        target: [mastery.userId, mastery.unitId],
        set: {
          score,
          attempts: sql`${mastery.attempts} + ${entry.total}`,
          correct: sql`${mastery.correct} + ${entry.correct}`,
          lastSeenAt: new Date(),
          nextReviewAt,
        },
      });
  }
}

export async function latestAttempt(db: Db, userId: string) {
  const [row] = await db
    .select()
    .from(examAttempts)
    .where(eq(examAttempts.userId, userId))
    .orderBy(desc(examAttempts.createdAt))
    .limit(1);
  return row ?? null;
}
