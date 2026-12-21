import { assertSameOrigin, HttpError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { studySessions } from "@/db/schema";
import {
  activeSession,
  effectiveAllowlist,
  effectiveApps,
  enqueueCommand,
  getSettings,
  latestAgent,
  logEvent,
} from "@/lib/store";
import { parseCategory, parseIntInRange } from "@/lib/validation";
import type { StartSessionPayload } from "@/lib/types";

export const runtime = "nodejs";

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const db = await getDb();
  const user = await requireUser(db);
  const body = await readJson(req);
  const settings = await getSettings(db, user.id);
  const category = parseCategory(body.category, "programming");
  const plannedMinutes = parseIntInRange(
    body.plannedMinutes ?? settings.defaultSessionMinutes,
    5,
    Math.min(480, settings.emergencyAutoEndMinutes),
    "plannedMinutes",
  );

  const agent = await latestAgent(db, user.id);
  if (!agent) throw new HttpError(409, "no_agent_paired");
  if (await activeSession(db, user.id)) throw new HttpError(409, "session_already_active");

  const allowlist = await effectiveAllowlist(db, user.id, category);
  const apps = await effectiveApps(db, user.id, category);
  const hardStopAt = new Date(Date.now() + plannedMinutes * 60_000);

  const [session] = await db
    .insert(studySessions)
    .values({
      userId: user.id,
      agentId: agent.id,
      category,
      plannedMinutes,
      status: "pending",
      stats: { allowlistCount: allowlist.length, appCount: apps.length },
    })
    .returning();

  const payload: StartSessionPayload = {
    sessionId: session!.id,
    category,
    plannedMinutes,
    hardStopAt: hardStopAt.toISOString(),
    allowlist,
    apps,
    options: {
      enforceApps: settings.enforceApps,
      blockQuic: settings.blockQuic,
      blockDoh: settings.blockDoh,
      allowSystemApps: settings.allowSystemApps,
    },
  };

  const command = await enqueueCommand(db, {
    userId: user.id,
    agentId: agent.id,
    sessionId: session!.id,
    type: "start_session",
    payload: payload as unknown as Record<string, unknown>,
    ttlSeconds: 120,
  });

  await logEvent(db, {
    userId: user.id,
    agentId: agent.id,
    sessionId: session!.id,
    kind: "session.start_requested",
    message: `Start ${category} session for ${plannedMinutes} min`,
    data: { allowlist: allowlist.length, apps: apps.length },
  });

  return { sessionId: session!.id, commandId: command.id };
});
