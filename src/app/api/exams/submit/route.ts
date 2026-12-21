import { assertSameOrigin, HttpError, readJson, route } from "@/lib/api";
import { isUuid, requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { submitExam } from "@/lib/exam-service";
import { endExamLockdown } from "@/lib/exam-lockdown";
import { activeSession, getSettings, logEvent } from "@/lib/store";

export const runtime = "nodejs";

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const db = await getDb();
  const user = await requireUser(db);
  const body = await readJson(req);
  const questionIds = Array.isArray(body.questionIds)
    ? body.questionIds.filter((id): id is string => isUuid(id)).slice(0, 50)
    : [];
  const answers = Array.isArray(body.answers)
    ? body.answers
        .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
        .slice(0, 50)
        .map((item) => ({
          questionId: String(item.questionId ?? ""),
          optionId: typeof item.optionId === "string" ? item.optionId : undefined,
          text: typeof item.text === "string" ? item.text : undefined,
        }))
    : [];
  if (questionIds.length === 0) throw new HttpError(400, "no_questions");

  const settings = await getSettings(db, user.id);
  const session = await activeSession(db, user.id);
  const result = await submitExam(db, user.id, {
    questionIds,
    answers,
    sessionId: session?.id ?? null,
    passScore: settings.examPassScore,
  });
  // Submitting ends the lockdown: the tutor and the network come back at once.
  await endExamLockdown(db, user.id, session?.id ?? null);
  await logEvent(db, {
    userId: user.id,
    sessionId: session?.id ?? null,
    kind: "exam.submitted",
    severity: result.passed ? "info" : "warn",
    message: `Exam ${result.passed ? "passed" : "failed"} with ${result.score}%`,
    data: { attemptId: result.attemptId, score: result.score, weakUnitIds: result.weakUnitIds },
  });
  return result;
});
