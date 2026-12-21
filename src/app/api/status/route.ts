import { route } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { countEnabled } from "@/lib/seed";
import { activeSession, getSettings, latestAgent, recentSessions, summarizeSessions } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async () => {
  const db = await getDb();
  const user = await requireUser(db);
  const [agent, session, settings, counts, recent] = await Promise.all([
    latestAgent(db, user.id),
    activeSession(db, user.id),
    getSettings(db, user.id),
    countEnabled(db, user.id),
    recentSessions(db, user.id, 60),
  ]);
  const lastSeen = agent?.lastSeenAt ? new Date(agent.lastSeenAt).getTime() : 0;
  const online = Boolean(lastSeen && Date.now() - lastSeen < 90_000);
  return {
    agent: agent
      ? {
          id: agent.id,
          name: agent.name,
          online,
          lastSeenAt: agent.lastSeenAt,
          version: agent.version,
          status: agent.status ?? null,
        }
      : null,
    session: session
      ? {
          id: session.id,
          category: session.category,
          status: session.status,
          startedAt: session.startedAt,
          plannedMinutes: session.plannedMinutes,
          agentId: session.agentId,
        }
      : null,
    settings: { ...settings, stopPassphraseHash: settings.stopPassphraseHash ? "set" : null },
    counts,
    stats: summarizeSessions(recent),
    now: new Date().toISOString(),
  };
});
