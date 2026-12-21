import { and, desc, eq } from "drizzle-orm";
import { agents, examAttempts } from "@/db/schema";
import { assertSameOrigin, HttpError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { issueAuthorization } from "@/lib/authz";
import { getDb } from "@/lib/db";
import { activeSession, enqueueCommand, getSettings, logEvent } from "@/lib/store";

export const runtime = "nodejs";

/**
 * Achievement unlock. The agent only accepts this if the authorization is signed,
 * unexpired and unused; the dashboard only issues one when a graded exam attempt
 * recorded by the server passed the configured threshold.
 */
export const POST = route(async (req) => {
  assertSameOrigin(req);
  const db = await getDb();
  const user = await requireUser(db);
  await readJson(req);
  const session = await activeSession(db, user.id);
  if (!session || !session.agentId) throw new HttpError(409, "no_active_session");

  const [attempt] = await db
    .select()
    .from(examAttempts)
    .where(and(eq(examAttempts.sessionId, session.id), eq(examAttempts.userId, user.id)))
    .orderBy(desc(examAttempts.createdAt))
    .limit(1);
  if (!attempt) throw new HttpError(409, "no_exam_attempt");
  if (!attempt.passed) throw new HttpError(403, "exam_not_passed");

  const settings = await getSettings(db, user.id);
  if (attempt.score < settings.examPassScore) {
    throw new HttpError(403, "below_pass_score", { score: attempt.score, minimum: settings.examPassScore });
  }

  const [agent] = await db.select().from(agents).where(eq(agents.id, session.agentId)).limit(1);
  if (!agent?.signingKey) throw new HttpError(409, "agent_has_no_signing_key");

  const authorization = await issueAuthorization(agent.signingKey, session.id, "achievement", 180);
  await enqueueCommand(db, {
    userId: user.id,
    agentId: session.agentId,
    sessionId: session.id,
    type: "stop_session",
    payload: { sessionId: session.id, authorization },
    ttlSeconds: 180,
  });
  await logEvent(db, {
    userId: user.id,
    agentId: session.agentId,
    sessionId: session.id,
    kind: "session.achievement_unlock",
    message: `Achievement unlock issued (score ${attempt.score})`,
    data: { attemptId: attempt.id, score: attempt.score },
  });
  return { ok: true, authorization };
});
