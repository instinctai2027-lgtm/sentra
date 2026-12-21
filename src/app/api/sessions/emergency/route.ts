import { eq } from "drizzle-orm";
import { studySessions } from "@/db/schema";
import { assertSameOrigin, HttpError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { activeSession, logEvent } from "@/lib/store";

export const runtime = "nodejs";

const REASONS = ["medical", "family", "work_or_university", "laptop_troubleshooting", "other"];

/**
 * Records an emergency exit that already happened locally. The agent performs the
 * exit offline; this endpoint only mirrors the record so history and accountability
 * survive even if the network was down at the time.
 */
export const POST = route(async (req) => {
  assertSameOrigin(req);
  const db = await getDb();
  const user = await requireUser(db);
  const body = await readJson(req);
  const reason = typeof body.reason === "string" ? body.reason : "";
  if (!REASONS.includes(reason)) throw new HttpError(400, "invalid_reason");
  const note = typeof body.note === "string" ? body.note.slice(0, 500) : "";

  const session = await activeSession(db, user.id);
  if (session) {
    await db
      .update(studySessions)
      .set({ status: "aborted", endedAt: new Date(), endedReason: `emergency:${reason}` })
      .where(eq(studySessions.id, session.id));
  }
  await logEvent(db, {
    userId: user.id,
    agentId: session?.agentId ?? null,
    sessionId: session?.id ?? null,
    kind: "exit.emergency",
    severity: "warn",
    message: `Emergency exit: ${reason}`,
    data: { reason, note },
  });
  return { ok: true };
});
