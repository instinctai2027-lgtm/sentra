import { and, eq, isNull } from "drizzle-orm";
import { agents } from "@/db/schema";
import type { Db } from "./db";
import { enqueueCommand, logEvent } from "./store";

/**
 * One place that puts the machine into exam lockdown. Every exam type goes through
 * here - daily quiz, comprehensive paper, and anything added later - so the tutor
 * lock, the network block and the app lock are never something a screen has to
 * remember. The tutor refuses to answer whenever the agent reports EXAM_MODE.
 */
export async function beginExamLockdown(
  db: Db,
  userId: string,
  sessionId: string | null,
): Promise<{ queued: boolean; agentId: string | null }> {
  const [agent] = await db
    .select({ id: agents.id })
    .from(agents)
    .where(and(eq(agents.userId, userId), isNull(agents.revokedAt)))
    .limit(1);
  if (!agent) return { queued: false, agentId: null };

  await enqueueCommand(db, {
    userId,
    agentId: agent.id,
    sessionId: sessionId ?? null,
    type: "enter_exam",
    payload: { reason: "exam_started", aiDisabled: true },
    ttlSeconds: 6 * 3600,
  });
  await logEvent(db, {
    userId,
    agentId: agent.id,
    sessionId: sessionId ?? null,
    kind: "exam.lockdown_requested",
    message: "Exam lockdown requested: network blocked, AI disabled for the whole paper",
  });
  return { queued: true, agentId: agent.id };
}

/** Coming out of the exam restores the tutor and the network at once. */
export async function endExamLockdown(db: Db, userId: string, sessionId: string | null): Promise<boolean> {
  const [agent] = await db
    .select({ id: agents.id })
    .from(agents)
    .where(and(eq(agents.userId, userId), isNull(agents.revokedAt)))
    .limit(1);
  if (!agent) return false;
  await enqueueCommand(db, {
    userId,
    agentId: agent.id,
    sessionId: sessionId ?? null,
    type: "exit_exam",
    payload: {},
    ttlSeconds: 6 * 3600,
  });
  return true;
}
