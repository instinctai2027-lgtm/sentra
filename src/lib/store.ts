import { and, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { agents, allowlistRules, appRules, commands, events, settings, studySessions } from "@/db/schema";
import type { Db } from "./db";
import { sha256Hex } from "./crypto";
import { DEFAULT_SETTINGS, type AllowRule, type AppRule, type UserSettings } from "./types";
import { ALWAYS_ON_CATEGORIES, type Category } from "./validation";

export type AgentRow = typeof agents.$inferSelect;
export type SessionRow = typeof studySessions.$inferSelect;

export async function getSettings(db: Db, userId: string): Promise<UserSettings> {
  const rows = await db.select().from(settings).where(eq(settings.userId, userId)).limit(1);
  const stored = (rows[0]?.data ?? {}) as Partial<UserSettings>;
  return { ...DEFAULT_SETTINGS, ...stored };
}

export async function saveSettings(
  db: Db,
  userId: string,
  patch: Partial<UserSettings>,
): Promise<UserSettings> {
  const current = await getSettings(db, userId);
  const next: UserSettings = { ...current, ...patch };
  await db
    .insert(settings)
    .values({ userId, data: next, updatedAt: new Date() })
    .onConflictDoUpdate({ target: settings.userId, set: { data: next, updatedAt: new Date() } });
  return next;
}

/** Rules active for a session category: its own rules plus the always-on ones. */
export async function effectiveAllowlist(
  db: Db,
  userId: string,
  category: Category,
): Promise<AllowRule[]> {
  const categories = Array.from(new Set<Category>([category, ...ALWAYS_ON_CATEGORIES]));
  const rows = await db
    .select({ pattern: allowlistRules.pattern, kind: allowlistRules.kind, category: allowlistRules.category })
    .from(allowlistRules)
    .where(
      and(
        eq(allowlistRules.userId, userId),
        eq(allowlistRules.enabled, true),
        inArray(allowlistRules.category, categories),
      ),
    );
  return rows.map((row) => ({
    pattern: row.pattern,
    kind: row.kind as AllowRule["kind"],
    category: row.category as Category,
  }));
}

export async function effectiveApps(db: Db, userId: string, category: Category): Promise<AppRule[]> {
  const categories = Array.from(new Set<Category>([category, ...ALWAYS_ON_CATEGORIES]));
  const rows = await db
    .select({ match: appRules.match, name: appRules.name })
    .from(appRules)
    .where(
      and(eq(appRules.userId, userId), eq(appRules.enabled, true), inArray(appRules.category, categories)),
    );
  return rows.map((row) => ({ match: row.match, name: row.name }));
}

export async function listAgents(db: Db, userId: string): Promise<AgentRow[]> {
  return db
    .select()
    .from(agents)
    .where(and(eq(agents.userId, userId), isNull(agents.revokedAt)))
    .orderBy(desc(agents.pairedAt));
}

export async function latestAgent(db: Db, userId: string): Promise<AgentRow | null> {
  const rows = await listAgents(db, userId);
  return rows[0] ?? null;
}

export async function activeSession(db: Db, userId: string): Promise<SessionRow | null> {
  const rows = await db
    .select()
    .from(studySessions)
    .where(
      and(
        eq(studySessions.userId, userId),
        or(eq(studySessions.status, "active"), eq(studySessions.status, "pending"), eq(studySessions.status, "stopping")),
      ),
    )
    .orderBy(desc(studySessions.startedAt))
    .limit(1);
  return rows[0] ?? null;
}

export async function recentSessions(db: Db, userId: string, limit = 30): Promise<SessionRow[]> {
  return db
    .select()
    .from(studySessions)
    .where(eq(studySessions.userId, userId))
    .orderBy(desc(studySessions.startedAt))
    .limit(limit);
}

export async function logEvent(
  db: Db,
  input: {
    userId: string;
    agentId?: string | null;
    sessionId?: string | null;
    kind: string;
    message: string;
    severity?: "info" | "warn" | "error";
    data?: Record<string, unknown>;
  },
): Promise<void> {
  await db.insert(events).values({
    userId: input.userId,
    agentId: input.agentId ?? null,
    sessionId: input.sessionId ?? null,
    kind: input.kind,
    severity: input.severity ?? "info",
    message: input.message,
    data: input.data ?? null,
  });
}

/** Integrity checksum over a command envelope (authenticity comes from the agent bearer token). */
export async function commandSignature(command: {
  id: string;
  type: string;
  sessionId: string | null;
  payload: Record<string, unknown>;
  createdAt: string;
}): Promise<string> {
  return sha256Hex(
    JSON.stringify([command.id, command.type, command.sessionId, command.payload, command.createdAt]),
  );
}

export async function enqueueCommand(
  db: Db,
  input: {
    userId: string;
    agentId: string;
    sessionId?: string | null;
    type: string;
    payload: Record<string, unknown>;
    ttlSeconds?: number;
  },
): Promise<typeof commands.$inferSelect> {
  const expiresAt = input.ttlSeconds ? new Date(Date.now() + input.ttlSeconds * 1000) : null;
  const [row] = await db
    .insert(commands)
    .values({
      userId: input.userId,
      agentId: input.agentId,
      sessionId: input.sessionId ?? null,
      type: input.type,
      payload: input.payload,
      status: "pending",
      expiresAt,
    })
    .returning();
  return row!;
}

export type Stats = {
  todaySeconds: number;
  weekSeconds: number;
  totalSeconds: number;
  sessionCount: number;
  streakDays: number;
  byCategory: Record<string, number>;
  daily: { day: string; seconds: number }[];
};

/** Local calendar day key (YYYY-MM-DD). Never use toISOString here: it shifts the day in Cairo. */
function dayKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function summarizeSessions(rows: SessionRow[], now = new Date()): Stats {
  const startOfDay = new Date(now);
  startOfDay.setHours(0, 0, 0, 0);
  const weekAgo = new Date(startOfDay);
  weekAgo.setDate(weekAgo.getDate() - 6);

  let todaySeconds = 0;
  let weekSeconds = 0;
  let totalSeconds = 0;
  const byCategory: Record<string, number> = {};
  const dailyMap = new Map<string, number>();
  const days = new Set<string>();

  for (const row of rows) {
    const started = new Date(row.startedAt);
    const seconds =
      row.enforcedSeconds > 0
        ? row.enforcedSeconds
        : row.endedAt
          ? Math.max(0, Math.round((new Date(row.endedAt).getTime() - started.getTime()) / 1000))
          : row.status === "active"
            ? Math.max(0, Math.round((now.getTime() - started.getTime()) / 1000))
            : 0;
    if (seconds <= 0) continue;
    totalSeconds += seconds;
    byCategory[row.category] = (byCategory[row.category] ?? 0) + seconds;
    if (started >= startOfDay) todaySeconds += seconds;
    if (started >= weekAgo) weekSeconds += seconds;
    const key = dayKey(started);
    dailyMap.set(key, (dailyMap.get(key) ?? 0) + seconds);
    if (seconds >= 60) days.add(key);
  }

  let streakDays = 0;
  const cursor = new Date(startOfDay);
  // A streak counts consecutive days with a session, ending today or yesterday.
  if (!days.has(dayKey(cursor))) cursor.setDate(cursor.getDate() - 1);
  while (days.has(dayKey(cursor))) {
    streakDays += 1;
    cursor.setDate(cursor.getDate() - 1);
  }

  const daily: { day: string; seconds: number }[] = [];
  for (let i = 6; i >= 0; i -= 1) {
    const day = new Date(startOfDay);
    day.setDate(day.getDate() - i);
    const key = dayKey(day);
    daily.push({ day: key, seconds: dailyMap.get(key) ?? 0 });
  }

  return {
    todaySeconds,
    weekSeconds,
    totalSeconds,
    sessionCount: rows.length,
    streakDays,
    byCategory,
    daily,
  };
}

/**
 * Pushes the current allowlist/apps/options to the agent when a session is live,
 * so edits made mid-session take effect without restarting it.
 */
/**
 * Ad blocking is always on, so its toggle is pushed to every paired agent even
 * when no study session exists. The allowlist still wins inside the agent.
 */
export async function pushAdblockSetting(db: Db, userId: string, enabled: boolean): Promise<number> {
  const paired = await db.select({ id: agents.id }).from(agents).where(eq(agents.userId, userId));
  for (const agent of paired) {
    await enqueueCommand(db, {
      userId,
      agentId: agent.id,
      type: "update_config",
      payload: { adblock: enabled },
      ttlSeconds: 900,
    });
  }
  return paired.length;
}

export async function refreshActiveConfig(db: Db, userId: string): Promise<boolean> {
  const session = await activeSession(db, userId);
  if (!session || !session.agentId || session.status === "pending") return false;
  const settings = await getSettings(db, userId);
  const allowlist = await effectiveAllowlist(db, userId, session.category as Category);
  const apps = await effectiveApps(db, userId, session.category as Category);
  await enqueueCommand(db, {
    userId,
    agentId: session.agentId,
    sessionId: session.id,
    type: "update_config",
    payload: {
      sessionId: session.id,
      allowlist,
      apps,
      options: {
        enforceApps: settings.enforceApps,
        blockQuic: settings.blockQuic,
        blockDoh: settings.blockDoh,
        allowSystemApps: settings.allowSystemApps,
      },
    },
    ttlSeconds: 300,
  });
  return true;
}
