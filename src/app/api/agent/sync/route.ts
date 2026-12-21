import { and, asc, desc, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { agents, commands, events, studySessions } from "@/db/schema";
import type { AgentStatus } from "@/db/schema";
import { clientIp, HttpError, rateLimit, readJson, route } from "@/lib/api";
import { safeEqual, sha256Hex } from "@/lib/crypto";
import { getDb, type Db } from "@/lib/db";
import { commandSignature, logEvent } from "@/lib/store";
import { applyVerdict } from "@/lib/studyfiles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ack = { id?: unknown; ok?: unknown; result?: unknown; error?: unknown };

async function authenticate(db: Db, req: Request) {
  const header = req.headers.get("authorization") ?? "";
  const match = /^Bearer\s+([0-9a-f-]{36})\.([A-Za-z0-9_-]{16,})$/.exec(header);
  if (!match) throw new HttpError(401, "missing_agent_token");
  const agentId = match[1]!;
  const token = match[2]!;
  const [agent] = await db.select().from(agents).where(eq(agents.id, agentId)).limit(1);
  if (!agent || agent.revokedAt) throw new HttpError(401, "unknown_agent");
  if (!safeEqual(await sha256Hex(token), agent.tokenHash)) throw new HttpError(401, "bad_agent_token");
  return agent;
}


type LogRow = { ts?: unknown; kind?: unknown; message?: unknown; sessionId?: unknown; data?: unknown };

/**
 * The laptop's own event lines. During an exam the tutor refuses in the local
 * service, so the refusal is only visible here if the agent sends it up: this is
 * what puts an AI attempt on the exam result. Kinds are namespaced so a laptop
 * line can never impersonate a dashboard event.
 */
async function storeAgentLogs(
  db: Db,
  userId: string,
  agentId: string,
  body: Record<string, unknown>,
  status: Record<string, unknown>,
): Promise<void> {
  const logs = Array.isArray(body.logs) ? (body.logs as LogRow[]).slice(0, 40) : [];
  if (logs.length === 0) return;

  const agentSessionId = typeof status.sessionId === "string" ? status.sessionId : null;
  let sessionRowId: string | null = null;
  if (agentSessionId) {
    const [row] = await db
      .select({ id: studySessions.id })
      .from(studySessions)
      .where(and(eq(studySessions.userId, userId), sql`${studySessions.stats}->>'sessionId' = ${agentSessionId}`))
      .orderBy(desc(studySessions.startedAt))
      .limit(1);
    sessionRowId = row?.id ?? null;
  }

  const rows = logs
    .filter((row) => typeof row.kind === "string" && typeof row.message === "string")
    .map((row) => {
      const kind = `agent.${String(row.kind).slice(0, 60)}`;
      const severity = /attempt|tamper|bypass|blocked|failed/.test(kind) ? "warn" : "info";
      const data = (typeof row.data === "object" && row.data ? row.data : {}) as Record<string, unknown>;
      return {
        userId,
        agentId,
        sessionId: sessionRowId,
        kind,
        severity,
        message: String(row.message).slice(0, 500),
        data: { ...data, agentTs: typeof row.ts === "string" ? row.ts : null },
      };
    });
  if (rows.length) await db.insert(events).values(rows);
}

export const POST = route(async (req) => {
  rateLimit(`sync:${clientIp(req)}`, 400, 60_000);
  const db = await getDb();
  const agent = await authenticate(db, req);
  const body = await readJson(req);
  const now = new Date();

  const status = (typeof body.status === "object" && body.status ? body.status : {}) as AgentStatus;
  const version = typeof body.version === "string" ? body.version.slice(0, 32) : agent.version;

  await db.update(agents).set({ lastSeenAt: now, status, version }).where(eq(agents.id, agent.id));

  await storeAgentLogs(db, agent.userId, agent.id, body, status);

  const acks = Array.isArray(body.acks) ? (body.acks as Ack[]).slice(0, 20) : [];
  for (const ack of acks) {
    if (typeof ack.id !== "string") continue;
    const [command] = await db
      .select()
      .from(commands)
      .where(and(eq(commands.id, ack.id), eq(commands.agentId, agent.id)))
      .limit(1);
    if (!command || command.status === "done" || command.status === "failed") continue;

    const ok = ack.ok === true;
    const result = (typeof ack.result === "object" && ack.result ? ack.result : {}) as Record<string, unknown>;
    if (!ok && typeof ack.error === "string") result.error = ack.error.slice(0, 500);

    await db
      .update(commands)
      .set({ status: ok ? "done" : "failed", completedAt: now, result })
      .where(eq(commands.id, command.id));

    if (command.type === "classify_file" && ok) {
      // The laptop's content check is the only thing that can move a file out of quarantine.
      const payload = (command.payload ?? {}) as Record<string, unknown>;
      const fileId = String(payload.fileId ?? result.fileId ?? "");
      if (fileId) {
        try {
          await applyVerdict(db, agent.userId, {
            fileId,
            study: result.study === true,
            kind: typeof result.kind === "string" ? result.kind : undefined,
            reasonAr: typeof result.reasonAr === "string" ? result.reasonAr : undefined,
            reasonEn: typeof result.reasonEn === "string" ? result.reasonEn : undefined,
            excerpt: typeof result.excerpt === "string" ? result.excerpt : undefined,
            modelOffline: result.modelOffline === true,
          });
        } catch (error) {
          await logEvent(db, {
            userId: agent.userId,
            agentId: agent.id,
            kind: "file.verdict_failed",
            severity: "error",
            message: `Could not apply the content check for ${fileId}: ${String(error).slice(0, 200)}`,
          });
        }
      }
    }

    if (command.sessionId) {
      if (command.type === "start_session") {
        await db
          .update(studySessions)
          .set(
            ok
              ? { status: "active", startedAt: new Date(), stats: result }
              : { status: "failed", endedAt: now, endedReason: String(result.error ?? "agent_rejected") },
          )
          .where(eq(studySessions.id, command.sessionId));
      } else if (command.type === "stop_session") {
        await db
          .update(studySessions)
          .set({
            status: ok ? "completed" : "active",
            endedAt: ok ? now : null,
            enforcedSeconds: Number(result.enforcedSeconds ?? 0) || 0,
            endedReason: ok ? String(result.reason ?? "stopped_by_user") : null,
          })
          .where(eq(studySessions.id, command.sessionId));
      }
    }

    await logEvent(db, {
      userId: agent.userId,
      agentId: agent.id,
      sessionId: command.sessionId,
      kind: `command.${command.type}.${ok ? "done" : "failed"}`,
      severity: ok ? "info" : "error",
      message: `${command.type} ${ok ? "applied" : "failed"}`,
      data: result,
    });
  }

  await db
    .update(commands)
    .set({ status: "expired" })
    .where(
      and(
        eq(commands.agentId, agent.id),
        eq(commands.status, "pending"),
        isNull(commands.deliveredAt),
        lt(commands.expiresAt, now),
      ),
    );

  const pending = await db
    .select()
    .from(commands)
    .where(
      and(
        eq(commands.agentId, agent.id),
        eq(commands.status, "pending"),
        or(isNull(commands.expiresAt), gt(commands.expiresAt, now)),
      ),
    )
    .orderBy(asc(commands.createdAt))
    .limit(10);

  if (pending.length) {
    await db
      .update(commands)
      .set({ status: "delivered", deliveredAt: now })
      .where(inArray(commands.id, pending.map((row) => row.id)));
  }

  const envelope = await Promise.all(
    pending.map(async (row) => {
      const createdAt = new Date(row.createdAt).toISOString();
      return {
        id: row.id,
        type: row.type,
        sessionId: row.sessionId,
        payload: row.payload,
        createdAt,
        expiresAt: row.expiresAt ? new Date(row.expiresAt).toISOString() : null,
        signature: await commandSignature({
          id: row.id,
          type: row.type,
          sessionId: row.sessionId,
          payload: row.payload,
          createdAt,
        }),
      };
    }),
  );

  return { commands: envelope, serverTime: now.toISOString() };
});
