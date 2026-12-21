import { and, desc, eq, inArray } from "drizzle-orm";
import { curriculumUnits, examAttempts, questions } from "@/db/schema";
import type { Db } from "./db";
import { HttpError } from "./api";
import { buildExam, gradeExam, type Answer, type ExamQuestion, type Question } from "./exam";
import { toQuestion } from "./exam-service";
import { composePaper, selectForPaper } from "./exam-bank";
import type { PaceUnit, WeekSlot } from "./pacing";
import { buildRoadmap, coverageThroughWeek } from "./pacing";
import { orderedUnits } from "./coursemap";

/**
 * Comprehensive exams (امتحانات شاملة).
 *
 * They are their own exam type: longer, scheduled, and never started silently. The
 * caller must first ask for a preview, see exactly what is covered, and confirm.
 * Coverage follows the weeks that have actually elapsed at his school pace, so a
 * comprehensive exam never claims to cover material he has not reached.
 */

export const DEFAULT_DURATION_MINUTES = 90;
export const DEFAULT_PASS_MARK = 60;
export const MIN_DURATION_MINUTES = 30;
export const MAX_DURATION_MINUTES = 240;

export type Coverage = {
  subject: string;
  scope: "term" | "full_subject";
  throughWeek: number;
  units: { unitId: string; title: string; pageStart: number; pageEnd: number }[];
  lessonCount: number;
};

export type ExamPreview = {
  kind: "comprehensive";
  subject: string;
  coverage: Coverage;
  durationMinutes: number;
  passMark: number;
  /** The client must echo this back when it starts, so a start cannot be silent. */
  coverageToken: string;
  questionCount: number;
  warnings: string[];
};

export function coverageToken(coverage: Coverage, durationMinutes: number, passMark: number): string {
  const basis = JSON.stringify({
    subject: coverage.subject,
    scope: coverage.scope,
    throughWeek: coverage.throughWeek,
    units: coverage.units.map((unit) => unit.unitId).sort(),
    durationMinutes,
    passMark,
  });
  let hash = 0;
  for (let index = 0; index < basis.length; index += 1) {
    hash = (hash * 31 + basis.charCodeAt(index)) % 2147483647;
  }
  return `cov-${hash.toString(36)}`;
}

function lessonsFromSlots(slots: WeekSlot[]): Coverage["units"] {
  return slots.map((slot) => ({
    unitId: slot.unitId,
    title: slot.title,
    pageStart: slot.pageStart,
    pageEnd: slot.pageEnd,
  }));
}

/**
 * Builds the coverage for a comprehensive exam. `scope` "full_subject" takes every
 * lesson up to now; "term" takes the current term's weeks (default 12).
 */
export async function planComprehensive(
  db: Db,
  userId: string,
  input: {
    subject: string;
    academicYear: string;
    startDate: string;
    today: string;
    scope?: "term" | "full_subject";
    termWeeks?: number;
    pace?: number;
    durationMinutes?: number;
    passMark?: number;
  },
): Promise<ExamPreview> {
  const scope = input.scope === "full_subject" ? "full_subject" : "term";
  const order = await orderedUnits(db, userId, input.subject, input.academicYear);

  const rows = order.unitIds.length
    ? await db.select().from(curriculumUnits).where(inArray(curriculumUnits.id, order.unitIds))
    : [];
  const unitsById = new Map(rows.map((row) => [row.id, row]));
  // Weekly pacing works on lessons. A book that only lists chapters falls back to
  // those, but a chapter is never scheduled as if it were one week's lesson.
  // Units are typed by kind, not by a numeric level: only lessons pace a week.
  const hasLessons = rows.some((row) => row.kind === "lesson");
  const paceUnits: PaceUnit[] = order.unitIds
    .map((id, index) => {
      const row = unitsById.get(id);
      if (!row) return null;
      if (hasLessons && row.kind !== "lesson") return null;
      return {
        id: row.id,
        subject: input.subject,
        title: row.title,
        ordinal: index + 1,
        pageStart: row.pageStart ?? 0,
        pageEnd: row.pageEnd ?? row.pageStart ?? 0,
      } satisfies PaceUnit;
    })
    .filter((unit): unit is PaceUnit => unit !== null);

  const start = new Date(`${input.startDate}T00:00:00Z`).getTime();
  const now = new Date(`${input.today}T00:00:00Z`).getTime();
  const elapsedWeeks = Math.max(0, Math.floor((now - start) / (7 * 24 * 3600 * 1000)));
  const horizon = scope === "term" ? Math.min(elapsedWeeks, Math.max(1, input.termWeeks ?? 12)) : elapsedWeeks;

  const roadmap = buildRoadmap({
    units: paceUnits,
    startDate: input.startDate,
    weeks: Math.max(1, horizon + 1),
    paceBySubject: input.pace ? { [input.subject]: input.pace } : undefined,
  });
  const covered = coverageThroughWeek(roadmap, horizon);
  const coverage: Coverage = {
    subject: input.subject,
    scope,
    throughWeek: horizon,
    units: lessonsFromSlots(covered),
    lessonCount: covered.length,
  };

  const durationMinutes = Math.min(
    MAX_DURATION_MINUTES,
    Math.max(MIN_DURATION_MINUTES, input.durationMinutes ?? DEFAULT_DURATION_MINUTES),
  );
  const passMark = Math.min(100, Math.max(1, input.passMark ?? DEFAULT_PASS_MARK));
  const bank = await db
    .select({ id: questions.id })
    .from(questions)
    .where(and(eq(questions.userId, userId), inArray(questions.unitId, coverage.units.map((u) => u.unitId))));

  const warnings: string[] = [];
  if (order.source === "provisional") {
    warnings.push("الترتيب مؤقت لأن خريطة الكورسات لسه مجاتش: الترتيب من فهرس الكتاب.");
  }
  if (coverage.units.length === 0) {
    warnings.push("مفيش دروس اتغطت لحد دلوقتي، فمفيش امتحان شامل ممكن يتعمل.");
  }
  if (bank.length === 0) {
    warnings.push("مفيش أسئلة موثقة في بنك الأسئلة للدروس دي، فلازم تتراجع الأول.");
  }

  return {
    kind: "comprehensive",
    subject: input.subject,
    coverage,
    durationMinutes,
    passMark,
    coverageToken: coverageToken(coverage, durationMinutes, passMark),
    questionCount: bank.length,
    warnings,
  };
}

/**
 * Starts a comprehensive exam. A start without the preview token is refused, so the
 * dashboard cannot begin one without having shown the coverage first.
 */
export async function startComprehensive(
  db: Db,
  userId: string,
  input: {
    subject: string;
    academicYear: string;
    startDate: string;
    today: string;
    scope?: "term" | "full_subject";
    termWeeks?: number;
    pace?: number;
    durationMinutes?: number;
    passMark?: number;
    confirmedToken?: string;
    sessionId?: string | null;
    count?: number;
  },
): Promise<{
  attemptId: string;
  coverage: Coverage;
  durationMinutes: number;
  passMark: number;
  questions: {
    id: string;
    unitId: string;
    kind: string;
    prompt: string;
    options: { id: string; text: string }[];
    difficulty: number;
    section: string;
  }[];
}> {
  const preview = await planComprehensive(db, userId, input);
  if (!input.confirmedToken || input.confirmedToken !== preview.coverageToken) {
    throw new HttpError(409, "preview_required", JSON.stringify(preview));
  }
  const unitIds = preview.coverage.units.map((unit) => unit.unitId);
  if (unitIds.length === 0) throw new HttpError(409, "nothing_to_examine");

  const selection = await selectForPaper(db, userId, unitIds);
  const composed = composePaper(selection, Math.min(80, Math.max(1, input.count ?? 40)));
  if (composed.questions.length === 0) throw new HttpError(409, "no_verified_questions");

  const exam = buildExam({
    questions: composed.questions,
    currentUnitIds: unitIds,
    previousUnitIds: [],
    weakUnitIds: [],
    count: Math.min(80, Math.max(1, input.count ?? 40)),
  });
  if (exam.questions.length === 0) throw new HttpError(409, "no_verified_questions");

  const [attempt] = await db
    .insert(examAttempts)
    .values({
      userId,
      sessionId: input.sessionId ?? null,
      score: 0,
      passed: false,
      kind: "comprehensive",
      coverage: preview.coverage,
      durationMinutes: preview.durationMinutes,
      passMark: preview.passMark,
      answers: { startedAt: new Date().toISOString(), questionIds: exam.questions.map((q) => q.id) },
    })
    .returning();

  return {
    attemptId: attempt!.id,
    coverage: preview.coverage,
    durationMinutes: preview.durationMinutes,
    passMark: preview.passMark,
    questions: exam.questions.map((question: ExamQuestion) => ({
      id: question.id,
      unitId: question.unitId,
      kind: question.kind,
      prompt: question.prompt,
      options: question.shuffledOptions.map((option) => ({ id: option.id, text: option.text })),
      difficulty: question.difficulty,
      section: question.section,
    })),
  };
}

/** Grades a comprehensive attempt on the server, with its own pass mark. */
export async function submitComprehensive(
  db: Db,
  userId: string,
  input: { attemptId: string; answers: Answer[] },
) {
  const [attempt] = await db
    .select()
    .from(examAttempts)
    .where(and(eq(examAttempts.id, input.attemptId), eq(examAttempts.userId, userId)))
    .limit(1);
  if (!attempt) throw new HttpError(404, "attempt_not_found");
  if (attempt.kind !== "comprehensive") throw new HttpError(400, "not_a_comprehensive_exam");
  if (attempt.passed || attempt.score > 0) throw new HttpError(409, "already_submitted");

  const stored = (attempt.answers ?? {}) as { questionIds?: string[] };
  const ids = stored.questionIds ?? [];
  if (ids.length === 0) throw new HttpError(409, "attempt_has_no_questions");

  const rows = await db
    .select()
    .from(questions)
    .where(and(eq(questions.userId, userId), inArray(questions.id, ids)));
  const ordered = ids
    .map((id) => rows.find((row) => row.id === id))
    .filter((row): row is (typeof rows)[number] => Boolean(row))
    .map((row) => {
      const question = toQuestion(row);
      return { ...question, section: "current" as const, shuffledOptions: question.options };
    });

  const result = gradeExam(
    { questions: ordered, split: { current: 100, previous: 0, weak: 0 }, rejected: [] },
    input.answers,
    attempt.passMark ?? DEFAULT_PASS_MARK,
  );

  await db
    .update(examAttempts)
    .set({
      score: result.score,
      passed: result.passed,
      answers: { ...(attempt.answers ?? {}), answers: input.answers, weakUnitIds: result.weakUnitIds },
    })
    .where(eq(examAttempts.id, attempt.id));

  return {
    attemptId: attempt.id,
    score: result.score,
    passed: result.passed,
    passMark: attempt.passMark ?? DEFAULT_PASS_MARK,
    coverage: attempt.coverage ?? null,
    weakUnitIds: result.weakUnitIds,
    graded: result.graded,
  };
}

export async function latestComprehensive(db: Db, userId: string, subject?: string) {
  const rows = await db
    .select()
    .from(examAttempts)
    .where(and(eq(examAttempts.userId, userId), eq(examAttempts.kind, "comprehensive")))
    .orderBy(desc(examAttempts.createdAt))
    .limit(20);
  const filtered = subject
    ? rows.filter((row) => (row.coverage as { subject?: string } | null)?.subject === subject)
    : rows;
  return filtered;
}
