import { eq } from "drizzle-orm";
import { assertSameOrigin, HttpError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { studySessions } from "@/db/schema";
import { activeSession, enqueueCommand, getSettings, logEvent } from "@/lib/store";
import { verifyPassword } from "@/lib/crypto";

export const runtime = "nodejs";

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const db = await getDb();
  const user = await requireUser(db);
  const body = await readJson(req);
  const session = await activeSession(db, user.id);
  if (!session) throw new HttpError(409, "no_active_session");

  const settings = await getSettings(db, user.id);
  const elapsedMinutes = (Date.now() - new Date(session.startedAt).getTime()) / 60_000;
  const early = elapsedMinutes < settings.minSessionMinutes;
  let reason = "stopped_by_user";

  if (early) {
    const passphrase = typeof body.passphrase === "string" ? body.passphrase : "";
    if (!settings.stopPassphraseHash) {
      throw new HttpError(409, "early_stop_requires_passphrase", {
        elapsedMinutes: Math.round(elapsedMinutes),
        minimum: settings.minSessionMinutes,
      });
    }
    if (!passphrase || !(await verifyPassword(passphrase, settings.stopPassphraseHash))) {
      throw new HttpError(403, "invalid_passphrase", {
        elapsedMinutes: Math.round(elapsedMinutes),
        minimum: settings.minSessionMinutes,
      });
    }
    reason = "early_stop_authorised";
  }

  if (!session.agentId) throw new HttpError(409, "session_has_no_agent");
  await enqueueCommand(db, {
    userId: user.id,
    agentId: session.agentId,
    sessionId: session.id,
    type: "stop_session",
    payload: { sessionId: session.id, reason },
    ttlSeconds: 120,
  });
  await db.update(studySessions).set({ status: "stopping" }).where(eq(studySessions.id, session.id));
  await logEvent(db, {
    userId: user.id,
    agentId: session.agentId,
    sessionId: session.id,
    kind: "session.stop_requested",
    message: `Stop requested (${reason})`,
    severity: early ? "warn" : "info",
  });

  return { ok: true, sessionId: session.id };
});
