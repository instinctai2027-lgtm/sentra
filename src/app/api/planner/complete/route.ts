import { assertSameOrigin, HttpError, readJson, route } from "@/lib/api";
import { isUuid, requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { completeTask } from "@/lib/plans";
import { logEvent } from "@/lib/store";

export const runtime = "nodejs";

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const db = await getDb();
  const user = await requireUser(db);
  const body = await readJson(req);
  if (!isUuid(body.taskId)) throw new HttpError(400, "invalid_task_id");
  await completeTask(db, user.id, body.taskId);
  await logEvent(db, { userId: user.id, kind: "planner.task_done", message: "Task completed", data: { taskId: body.taskId } });
  return { ok: true };
});
