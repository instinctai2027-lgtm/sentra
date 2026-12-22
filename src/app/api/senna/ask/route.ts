import { and, eq, isNull } from "drizzle-orm";
import { agents, commands } from "@/db/schema";
import { assertSameOrigin, HttpError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { enqueueCommand, logEvent } from "@/lib/store";
import { callHosted, examIsOpen, getAiStored, toPublic } from "@/lib/ai-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * A question for Senna. The dashboard cannot reach the laptop's tutor port, so the
 * question travels down the authenticated agent channel and the answer comes back in
 * the ack. Nothing is invented here: if the laptop is not linked, or the tutor is not
 * running, the screen is told that instead of an answer.
 */
const SYSTEM_PROMPT =
  "أنت سينا، مساعد مذاكرة للثانوية المصرية. جاوب بالعربي ببساطة، وما تخترعش حاجة مش موجودة.";

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const db = await getDb();
  const user = await requireUser(db);
  const body = await readJson(req);
  const question = String(body.question ?? "").trim();
  if (!question) throw new HttpError(400, "empty_question");
  if (question.length > 2000) throw new HttpError(400, "question_too_long");

  // The exam rule comes first and applies to every path: no AI answers during a paper.
  if (await examIsOpen(db, user.id)) {
    throw new HttpError(423, "exam_in_progress");
  }

  // Hosted first: a key the student pasted means the answer does not need his laptop.
  const stored = await getAiStored(db, user.id);
  const ai = toPublic(stored);
  if (stored.mode === "hosted" && ai.ready) {
    const result = await callHosted(stored, [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: question },
    ]);
    await logEvent(db, {
      userId: user.id,
      kind: "senna.answered",
      message: result.ok ? `Answered by ${result.model} (hosted)` : `Hosted provider failed: ${result.error}`,
    });
    if (!result.ok) {
      throw new HttpError(502, result.error, { message: result.message, canFallback: true });
    }
    return { answer: result.answer, source: "hosted", model: result.model };
  }

  const [target] = await db
    .select()
    .from(agents)
    .where(and(eq(agents.userId, user.id), isNull(agents.revokedAt)))
    .limit(1);
  if (!target) {
    const [any] = await db.select({ id: agents.id }).from(agents).where(eq(agents.userId, user.id)).limit(1);
    throw new HttpError(409, any ? "agent_revoked" : "no_agent");
  }

  const command = await enqueueCommand(db, {
    userId: user.id,
    agentId: target.id,
    type: "ask_tutor",
    payload: { question, subject: typeof body.subject === "string" ? body.subject : null },
    ttlSeconds: 600,
  });
  await logEvent(db, {
    userId: user.id,
    agentId: target.id,
    kind: "senna.asked",
    message: `Question sent to the local tutor (${question.length} chars)`,
    data: { commandId: command.id },
  });
  return { commandId: command.id, status: command.status };
});

/** Polling endpoint for the answer: pending, done with a result, or failed. */
export const GET = route(async (req) => {
  const db = await getDb();
  const user = await requireUser(db);
  const url = new URL(req.url);
  const commandId = url.searchParams.get("commandId") ?? "";
  if (!commandId) throw new HttpError(400, "missing_command");
  const [row] = await db
    .select()
    .from(commands)
    .where(and(eq(commands.id, commandId), eq(commands.userId, user.id)))
    .limit(1);
  if (!row) throw new HttpError(404, "unknown_command");
  return {
    commandId: row.id,
    status: row.status,
    result: row.result ?? null,
    error: row.status === "expired" ? "expired" : null,
  };
});
