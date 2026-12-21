import { assertSameOrigin, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { addTask, openTasks } from "@/lib/plans";
import { parseIntInRange } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async () => {
  const db = await getDb();
  const user = await requireUser(db);
  return { tasks: await openTasks(db, user.id) };
});

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const db = await getDb();
  const user = await requireUser(db);
  const body = await readJson(req);
  const date = typeof body.date === "string" ? body.date : new Date().toISOString().slice(0, 10);
  const kind = body.kind === "revision" || body.kind === "exam" ? body.kind : "study";
  const task = await addTask(db, user.id, {
    date,
    kind,
    mandatory: body.mandatory !== false,
    estimatedMinutes: parseIntInRange(body.estimatedMinutes ?? 30, 5, 600, "estimatedMinutes"),
    priority: parseIntInRange(body.priority ?? 50, 0, 100, "priority"),
  });
  return { task };
});
