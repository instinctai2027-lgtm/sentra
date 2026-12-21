import { and, desc, eq, gte, inArray, like, sql } from "drizzle-orm";
import {
  curriculumUnits,
  curriculumDocuments,
  events,
  examAttempts,
  mastery,
  questionResponses,
  questions,
  studySessions,
} from "@/db/schema";
import type { Db } from "./db";
import { orderedUnits } from "./coursemap";
import { addWeeks } from "./pacing";

/**
 * The study report. Every number here comes from recorded attempts and sessions.
 * Where there is not enough evidence the report says so instead of inventing a
 * weakness, and it never presents an estimate as a fact.
 */

export type WeakPoint = {
  unitId: string;
  title: string;
  mastery: number;
  attempts: number;
  wrong: number;
  accuracy: number;
};

export type StrongPoint = {
  unitId: string;
  title: string;
  mastery: number;
  attempts: number;
  correct: number;
  lastSeenAt: string | null;
};

export type RepeatedMistake = {
  unitId: string;
  title: string;
  questionId: string;
  prompt: string;
  wrongTimes: number;
};

export type NextAction = {
  unitId: string;
  title: string;
  reasonAr: string;
  estimatedMinutes: number;
  priority: number;
};

export type ProjectedFinish = {
  subject: string;
  /** Lessons not yet strong enough to count as done. */
  remainingLessons: number;
  pacePerWeek: number;
  weeks: number;
  date: string;
  noteAr: string | null;
};

export type IntegrityEvent = {
  kind: string;
  message: string;
  at: string;
};

export type StudyReport = {
  subject: string;
  generatedAt: string;
  weak: WeakPoint[];
  strong: StrongPoint[];
  repeated: RepeatedMistake[];
  nextActions: NextAction[];
  timeBySubject: { subject: string; minutes: number }[];
  timeByDay: { day: string; minutes: number }[];
  projectedFinish: ProjectedFinish[];
  integrityEvents: IntegrityEvent[];
  evidence: { attempts: number; questionsAnswered: number; sessions: number };
  notEnoughData: string[];
};

const MIN_ATTEMPTS_FOR_JUDGEMENT = 2;
const WEAK_ACCURACY = 0.6;
const STRONG_MASTERY = 80;

export async function buildStudyReport(
  db: Db,
  userId: string,
  input: { subject: string; from?: Date; to?: Date; estimatedMinutesPerLesson?: number },
): Promise<StudyReport> {
  const notEnoughData: string[] = [];
  const since = input.from ?? new Date(Date.now() - 90 * 24 * 3600 * 1000);

  // Everything below is independent, so it goes in one round trip per query rather
  // than a chain: on a serverless database each await is a network hop.
  const [units, masteryRows, attempts, responses, sessions, integrityEvents] = await Promise.all([
    db
      .select({
        id: curriculumUnits.id,
        title: curriculumUnits.title,
        subject: curriculumDocuments.subject,
      })
      .from(curriculumUnits)
      .innerJoin(curriculumDocuments, eq(curriculumDocuments.id, curriculumUnits.documentId))
      .where(eq(curriculumUnits.userId, userId)),
    db.select().from(mastery).where(eq(mastery.userId, userId)),
    db
      .select()
      .from(examAttempts)
      .where(and(eq(examAttempts.userId, userId), gte(examAttempts.createdAt, since)))
      .orderBy(desc(examAttempts.createdAt)),
    db
      .select({
        questionId: questionResponses.questionId,
        correct: questionResponses.correct,
        unitId: questions.unitId,
        prompt: questions.prompt,
      })
      .from(questionResponses)
      .innerJoin(questions, eq(questions.id, questionResponses.questionId))
      .where(eq(questionResponses.userId, userId)),
    db
      .select()
      .from(studySessions)
      .where(and(eq(studySessions.userId, userId), gte(studySessions.startedAt, since))),
    examIntegrityEvents(db, userId, since),
  ]);
  const titleOf = new Map(units.map((unit) => [unit.id, unit.title]));
  const subjectOf = new Map(units.map((unit) => [unit.id, unit.subject]));
  // A report is about one subject. A lesson from another book is not evidence about
  // this one, so it never shows up in this subject's weaknesses or strengths.
  const inScope = (unitId: string | null): boolean =>
    Boolean(unitId) && (!input.subject || subjectOf.get(unitId!) === input.subject);

  const wrongByUnit = new Map<string, number>();
  const wrongByQuestion = new Map<string, { unitId: string; prompt: string; wrong: number }>();
  for (const row of responses) {
    if (row.correct) continue;
    if (!inScope(row.unitId)) continue;
    if (row.unitId) wrongByUnit.set(row.unitId, (wrongByUnit.get(row.unitId) ?? 0) + 1);
    if (row.questionId) {
      const existing = wrongByQuestion.get(row.questionId);
      wrongByQuestion.set(row.questionId, {
        unitId: row.unitId ?? "",
        prompt: row.prompt,
        wrong: (existing?.wrong ?? 0) + 1,
      });
    }
  }

  const weak: WeakPoint[] = [];
  const strong: StrongPoint[] = [];
  for (const row of masteryRows) {
    const title = titleOf.get(row.unitId);
    if (!title || !inScope(row.unitId)) continue;
    const answered = row.attempts;
    const accuracy = answered > 0 ? row.correct / answered : 0;
    if (answered >= MIN_ATTEMPTS_FOR_JUDGEMENT && accuracy < WEAK_ACCURACY) {
      weak.push({
        unitId: row.unitId,
        title,
        mastery: row.score,
        attempts: answered,
        wrong: wrongByUnit.get(row.unitId) ?? 0,
        accuracy: Math.round(accuracy * 100) / 100,
      });
    }
    if (row.score >= STRONG_MASTERY && answered >= MIN_ATTEMPTS_FOR_JUDGEMENT) {
      strong.push({
        unitId: row.unitId,
        title,
        mastery: row.score,
        attempts: answered,
        correct: row.correct,
        lastSeenAt: row.lastSeenAt ? row.lastSeenAt.toISOString() : null,
      });
    }
  }
  weak.sort((a, b) => a.accuracy - b.accuracy || b.wrong - a.wrong);
  strong.sort((a, b) => b.mastery - a.mastery);

  const repeated: RepeatedMistake[] = [...wrongByQuestion.entries()]
    .filter(([, value]) => value.wrong >= 2 && value.unitId)
    .map(([questionId, value]) => ({
      unitId: value.unitId,
      title: titleOf.get(value.unitId) ?? "",
      questionId,
      prompt: value.prompt,
      wrongTimes: value.wrong,
    }))
    .sort((a, b) => b.wrongTimes - a.wrongTimes)
    .slice(0, 20);

  const perLessonMinutes = input.estimatedMinutesPerLesson ?? 45;
  const nextActions: NextAction[] = weak.slice(0, 5).map((point, index) => ({
    unitId: point.unitId,
    title: point.title,
    reasonAr: `دقة ${Math.round(point.accuracy * 100)}% في ${point.attempts} محاولة — محتاج مراجعة.`,
    estimatedMinutes: perLessonMinutes,
    priority: index + 1,
  }));
  for (const mistake of repeated.slice(0, 3)) {
    if (nextActions.some((action) => action.unitId === mistake.unitId)) continue;
    nextActions.push({
      unitId: mistake.unitId,
      title: mistake.title,
      reasonAr: `نفس السؤال غلط ${mistake.wrongTimes} مرات.`,
      estimatedMinutes: Math.max(15, Math.round(perLessonMinutes / 2)),
      priority: nextActions.length + 1,
    });
  }

  const projectedFinish = await projectFinish(db, userId, masteryRows);

  const timeBySubjectMap = new Map<string, number>();
  const timeByDayMap = new Map<string, number>();
  for (const session of sessions) {
    const minutes = Math.round((session.enforcedSeconds ?? 0) / 60);
    if (minutes === 0) continue;
    timeBySubjectMap.set(session.category, (timeBySubjectMap.get(session.category) ?? 0) + minutes);
    const day = session.startedAt.toISOString().slice(0, 10);
    timeByDayMap.set(day, (timeByDayMap.get(day) ?? 0) + minutes);
  }

  if (attempts.length === 0) notEnoughData.push("مفيش امتحانات متسجلة لسه، فمفيش نقاط ضعف أو قوة تتقال.");
  if (attempts.length > 0 && masteryRows.length === 0) notEnoughData.push("في امتحانات بس مفيش إتقان مسجل لسه للدروس.");
  if (sessions.length === 0) notEnoughData.push("مفيش جلسات مذاكرة مسجلة، فمفيش وقت محسوب.");
  if (weak.length === 0 && attempts.length > 0) notEnoughData.push("مفيش درس دقته أقل من ٦٠% بمحاولتين على الأقل.");

  return {
    subject: input.subject,
    generatedAt: new Date().toISOString(),
    weak,
    strong,
    repeated,
    nextActions,
    timeBySubject: [...timeBySubjectMap.entries()].map(([subject, minutes]) => ({ subject, minutes })),
    timeByDay: [...timeByDayMap.entries()].sort().map(([day, minutes]) => ({ day, minutes })),
    projectedFinish,
    integrityEvents,
    evidence: {
      attempts: attempts.length,
      questionsAnswered: responses.length,
      sessions: sessions.length,
    },
    notEnoughData,
  };
}


const DEFAULT_PACE_PER_WEEK = 1;
const STRONG_ENOUGH = 80;

/**
 * When the book will be finished at the school's pace. A lesson counts as done only
 * when its mastery is at 80 with at least two attempts behind it; anything else is
 * still ahead of him, and the date moves out as weeks slip. Nothing here guesses at
 * an official order: it uses the course map when one exists, the book order otherwise.
 */
async function projectFinish(
  db: Db,
  userId: string,
  masteryRows: { unitId: string; score: number; attempts: number }[],
): Promise<ProjectedFinish[]> {
  const done = new Set(
    masteryRows
      .filter((row) => row.score >= STRONG_ENOUGH && row.attempts >= MIN_ATTEMPTS_FOR_JUDGEMENT)
      .map((row) => row.unitId),
  );
  const documents = await db
    .select({ subject: curriculumDocuments.subject, academicYear: curriculumDocuments.academicYear })
    .from(curriculumDocuments)
    .where(eq(curriculumDocuments.userId, userId));
  const subjects = [...new Map(documents.map((row) => [row.subject, row.academicYear])).entries()];
  const today = new Date().toISOString().slice(0, 10);
  const out: ProjectedFinish[] = [];

  // Four subjects at once, not one after another: each orderedUnits call is its own
  // round trip, and a sequential loop made the report the slowest page on the site.
  const projected = await Promise.all(subjects.map(async ([subject, academicYear]) => {
    const order = await orderedUnits(db, userId, subject, academicYear);
    const unitIds = order.unitIds;
    if (unitIds.length === 0) return null;
    const rows = await db
      .select({ id: curriculumUnits.id, kind: curriculumUnits.kind })
      .from(curriculumUnits)
      .where(inArray(curriculumUnits.id, unitIds));
    const kindById = new Map(rows.map((row) => [row.id, row.kind]));
    const hasLessons = rows.some((row) => row.kind === "lesson");
    const paced = unitIds.filter((id) => (hasLessons ? kindById.get(id) === "lesson" : true));
    const remaining = paced.filter((id) => !done.has(id)).length;
    const pace = DEFAULT_PACE_PER_WEEK;
    const weeks = Math.ceil(remaining / pace);
    return {
      subject,
      remainingLessons: remaining,
      pacePerWeek: pace,
      weeks,
      date: addWeeks(today, weeks),
      noteAr:
        order.source === "provisional"
          ? "الترتيب من فهرس الكتاب لحد ما خريطة الكورسات الرسمية توصل."
          : null,
    } satisfies ProjectedFinish;
  }));
  out.push(...projected.filter((row): row is ProjectedFinish => row !== null));
  return out.sort((a, b) => b.weeks - a.weeks);
}

/** AI requests the laptop refused while an exam was running. */
async function examIntegrityEvents(db: Db, userId: string, since: Date): Promise<IntegrityEvent[]> {
  const rows = await db
    .select({ kind: events.kind, message: events.message, createdAt: events.createdAt })
    .from(events)
    .where(
      and(
        eq(events.userId, userId),
        gte(events.createdAt, since),
        like(events.kind, "agent.%attempt%"),
      ),
    )
    .orderBy(desc(events.createdAt))
    .limit(50);
  return rows.map((row) => ({
    kind: row.kind,
    message: row.message,
    at: row.createdAt.toISOString(),
  }));
}

/** Short report shown right after an exam: only what that attempt recorded. */
export async function buildPostExamReport(db: Db, userId: string, attemptId: string) {
  const [attempt] = await db
    .select()
    .from(examAttempts)
    .where(and(eq(examAttempts.id, attemptId), eq(examAttempts.userId, userId)))
    .limit(1);
  if (!attempt) return null;
  const rows = await db
    .select({
      correct: questionResponses.correct,
      unitId: questions.unitId,
      prompt: questions.prompt,
    })
    .from(questionResponses)
    .innerJoin(questions, eq(questions.id, questionResponses.questionId))
    .where(eq(questionResponses.attemptId, attemptId));

  const windowStart = attempt.sessionId
    ? (
        await db
          .select({ startedAt: studySessions.startedAt })
          .from(studySessions)
          .where(eq(studySessions.id, attempt.sessionId))
          .limit(1)
      )[0]?.startedAt ?? null
    : null;
  const integrity = windowStart
    ? await db
        .select({ kind: events.kind, message: events.message, createdAt: events.createdAt })
        .from(events)
        .where(
          and(
            eq(events.userId, userId),
            eq(events.sessionId, attempt.sessionId!),
            gte(events.createdAt, windowStart),
            like(events.kind, "agent.%attempt%"),
          ),
        )
        .orderBy(desc(events.createdAt))
        .limit(20)
    : [];

  const missed = rows.filter((row) => !row.correct);
  const byUnit = new Map<string, number>();
  for (const row of missed) {
    if (row.unitId) byUnit.set(row.unitId, (byUnit.get(row.unitId) ?? 0) + 1);
  }
  return {
    attemptId,
    score: attempt.score,
    passed: attempt.passed,
    kind: attempt.kind,
    coverage: attempt.coverage ?? null,
    answered: rows.length,
    missed: missed.length,
    missedByUnit: [...byUnit.entries()].map(([unitId, count]) => ({ unitId, count })),
    missedPrompts: missed.slice(0, 10).map((row) => row.prompt),
    integrityEvents: integrity.map((row) => ({
      kind: row.kind,
      message: row.message,
      at: row.createdAt.toISOString(),
    })),
    noteAr: rows.length === 0 ? "مفيش إجابات مسجلة للامتحان ده." : null,
  };
}

/** Time spent per day for the sparkline on the report screen. */
export async function timeSeries(db: Db, userId: string, days = 14) {
  const since = new Date(Date.now() - days * 24 * 3600 * 1000);
  const rows = await db
    .select({
      day: sql<string>`to_char(${studySessions.startedAt}, 'YYYY-MM-DD')`,
      minutes: sql<number>`coalesce(sum(${studySessions.enforcedSeconds}), 0)::int / 60`,
    })
    .from(studySessions)
    .where(and(eq(studySessions.userId, userId), gte(studySessions.startedAt, since)))
    .groupBy(sql`1`)
    .orderBy(sql`1`);
  return rows.map((row) => ({ day: row.day, minutes: Number(row.minutes) }));
}
