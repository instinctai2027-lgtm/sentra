import { and, eq, inArray, sql } from "drizzle-orm";
import { questionResponses, questions } from "@/db/schema";
import type { Db } from "./db";
import { HttpError } from "./api";
import type { Question } from "./exam";

/**
 * The question bank rules, as he set them:
 *
 * 1. The ministry assessments book is the primary source. Its items are official
 *    questions and make up most of every paper, quiz or comprehensive.
 * 2. An official item is only servable once its answer is verified - from the
 *    book's own answer key, or by him in the review screen. Nothing is invented.
 * 3. Generated questions fill the rest and are always labelled practice.
 * 4. A question he has already been served is not served again while unused
 *    questions remain for that lesson. When the pool is genuinely used up the
 *    caller is told so it can say so and prefer a re-worded item.
 * 5. A question he flagged is never served again.
 */

export type BankRow = typeof questions.$inferSelect;

export const OFFICIAL_ORIGIN = "official_assessment";
export const DEFAULT_OFFICIAL_SHARE = 0.7;

export function isOfficial(row: BankRow): boolean {
  return row.origin === OFFICIAL_ORIGIN;
}

export function isServable(row: BankRow): boolean {
  return row.verified && !row.flagged;
}

export async function markOfficial(
  db: Db,
  userId: string,
  questionIds: string[],
  pageRef?: number | null,
): Promise<number> {
  if (questionIds.length === 0) return 0;
  const rows = await db
    .update(questions)
    .set({ origin: OFFICIAL_ORIGIN, ...(pageRef ? { sourcePage: pageRef } : {}) })
    .where(and(eq(questions.userId, userId), inArray(questions.id, questionIds)))
    .returning({ id: questions.id });
  return rows.length;
}

export async function flagQuestion(
  db: Db,
  userId: string,
  questionId: string,
  reason: string,
): Promise<BankRow> {
  const [row] = await db
    .update(questions)
    .set({ flagged: true, flagReason: reason.slice(0, 500) })
    .where(and(eq(questions.userId, userId), eq(questions.id, questionId)))
    .returning();
  if (!row) throw new HttpError(404, "question_not_found");
  return row;
}

export async function unflagQuestion(db: Db, userId: string, questionId: string): Promise<BankRow> {
  const [row] = await db
    .update(questions)
    .set({ flagged: false, flagReason: null })
    .where(and(eq(questions.userId, userId), eq(questions.id, questionId)))
    .returning();
  if (!row) throw new HttpError(404, "question_not_found");
  return row;
}

/** He confirms an item that arrived without a printed answer. */
export async function verifyQuestion(db: Db, userId: string, questionId: string): Promise<BankRow> {
  const [row] = await db
    .update(questions)
    .set({ verified: true })
    .where(and(eq(questions.userId, userId), eq(questions.id, questionId)))
    .returning();
  if (!row) throw new HttpError(404, "question_not_found");
  return row;
}

export type PaperSelection = {
  /** Official items first: they should make up most of the paper. */
  official: Question[];
  /** Generated practice items, used to fill the rest. */
  practice: Question[];
  /** True when every servable question in scope has already been served. */
  poolExhausted: boolean;
  awaitingReview: number;
  excludedFlagged: number;
};

/**
 * Picks what a paper may serve. Both the daily quiz and the comprehensive paper go
 * through this one function, so neither can bypass the rules.
 */
export async function selectForPaper(db: Db, userId: string, scopeUnitIds: string[]): Promise<PaperSelection> {
  const rows = scopeUnitIds.length
    ? await db
        .select()
        .from(questions)
        .where(and(eq(questions.userId, userId), inArray(questions.unitId, scopeUnitIds)))
    : [];

  const seenRows = await db
    .select({ questionId: questionResponses.questionId })
    .from(questionResponses)
    .where(eq(questionResponses.userId, userId));
  const seen = new Set(seenRows.map((row) => row.questionId));

  const servable = rows.filter(isServable);
  const awaitingReview = rows.filter((row) => !row.verified && !row.flagged).length;
  const excludedFlagged = rows.filter((row) => row.flagged).length;

  const fresh = servable.filter((row) => !seen.has(row.id));
  const repeated = servable.filter((row) => seen.has(row.id));
  const poolExhausted = fresh.length === 0 && repeated.length > 0;
  const pool = poolExhausted ? repeated : fresh;

  return {
    official: pool.filter(isOfficial).map(toQuestion),
    practice: pool.filter((row) => !isOfficial(row)).map(toQuestion),
    poolExhausted,
    awaitingReview,
    excludedFlagged,
  };
}

/** Builds the paper's question list: official items fill the majority, practice fills the rest. */
export function composePaper(
  selection: PaperSelection,
  count: number,
  officialShare: number = DEFAULT_OFFICIAL_SHARE,
): { questions: Question[]; officialCount: number; practiceCount: number } {
  const target = Math.max(1, count);
  const officialTarget = Math.min(selection.official.length, Math.max(1, Math.round(target * officialShare)));
  const official = selection.official.slice(0, officialTarget);
  const practice = selection.practice.slice(0, Math.max(0, target - official.length));
  // If official items are short, practice fills the gap; if practice is short, more
  // official items are used. A paper is never padded with unverified questions.
  const extraOfficial = selection.official.slice(official.length, official.length + (target - official.length - practice.length));
  const questions = [...official, ...extraOfficial, ...practice];
  return {
    questions,
    officialCount: official.length + extraOfficial.length,
    practiceCount: practice.length,
  };
}

function toQuestion(row: BankRow): Question {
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

export type LessonCounts = {
  unitId: string;
  official: number;
  officialVerified: number;
  generated: number;
  awaitingReview: number;
  flagged: number;
  served: number;
  remaining: number;
};

/** Counts per lesson for the review screen and the report. */
export async function lessonCounts(db: Db, userId: string, unitIds: string[]): Promise<LessonCounts[]> {
  if (unitIds.length === 0) return [];
  const rows = await db
    .select({
      unitId: questions.unitId,
      official: sql<number>`count(*) filter (where ${questions.origin} = ${OFFICIAL_ORIGIN})::int`,
      officialVerified: sql<number>`count(*) filter (where ${questions.origin} = ${OFFICIAL_ORIGIN} and ${questions.verified})::int`,
      generated: sql<number>`count(*) filter (where ${questions.origin} <> ${OFFICIAL_ORIGIN})::int`,
      awaitingReview: sql<number>`count(*) filter (where not ${questions.verified} and not ${questions.flagged})::int`,
      flagged: sql<number>`count(*) filter (where ${questions.flagged})::int`,
    })
    .from(questions)
    .where(and(eq(questions.userId, userId), inArray(questions.unitId, unitIds)))
    .groupBy(questions.unitId);

  const questionRows = await db
    .select({ id: questions.id, unitId: questions.unitId })
    .from(questions)
    .where(and(eq(questions.userId, userId), inArray(questions.unitId, unitIds)));
  const seenRows = await db
    .select({ questionId: questionResponses.questionId })
    .from(questionResponses)
    .where(eq(questionResponses.userId, userId));
  const seen = new Set(seenRows.map((row) => row.questionId));
  const servedByUnit = new Map<string, number>();
  for (const row of questionRows) {
    if (row.unitId && seen.has(row.id)) servedByUnit.set(row.unitId, (servedByUnit.get(row.unitId) ?? 0) + 1);
  }

  return unitIds.map((unitId) => {
    const row = rows.find((item) => item.unitId === unitId);
    const official = row?.official ?? 0;
    const officialVerified = row?.officialVerified ?? 0;
    const generated = row?.generated ?? 0;
    const served = servedByUnit.get(unitId) ?? 0;
    return {
      unitId,
      official,
      officialVerified,
      generated,
      awaitingReview: row?.awaitingReview ?? 0,
      flagged: row?.flagged ?? 0,
      served,
      remaining: Math.max(0, officialVerified + generated - (row?.flagged ?? 0) - served),
    };
  });
}
