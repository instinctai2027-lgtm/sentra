import { and, eq } from "drizzle-orm";
import { agents, studySessions } from "@/db/schema";
import { assertSameOrigin, HttpError, readJson, route } from "@/lib/api";
import { isUuid, requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { logEvent } from "@/lib/store";

export const runtime = "nodejs";

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const db = await getDb();
  const user = await requireUser(db);
  const body = await readJson(req);
  if (!isUuid(body.agentId)) throw new HttpError(400, "invalid_agent_id");

  const [agent] = await db
    .update(agents)
    .set({ revokedAt: new Date() })
    .where(and(eq(agents.id, body.agentId), eq(agents.userId, user.id)))
    .returning();
  if (!agent) throw new HttpError(404, "agent_not_found");

  await db
    .update(studySessions)
    .set({ status: "aborted", endedAt: new Date(), endedReason: "agent_revoked" })
    .where(and(eq(studySessions.agentId, agent.id), eq(studySessions.status, "active")));

  await logEvent(db, { userId: user.id, agentId: agent.id, kind: "agent.revoked", message: `Revoked ${agent.name}` });
  return { ok: true };
});
