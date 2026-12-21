import { assertSameOrigin, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { ensureDayPlan } from "@/lib/plans";
import { getSettings, logEvent } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function todayParam(req: Request): string {
  const url = new URL(req.url);
  return url.searchParams.get("date") ?? new Date().toISOString().slice(0, 10);
}

export const GET = route(async (req) => {
  const db = await getDb();
  const user = await requireUser(db);
  const settings = await getSettings(db, user.id);
  return ensureDayPlan(db, user.id, todayParam(req), settings.availableStudyMinutes);
});

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const db = await getDb();
  const user = await requireUser(db);
  await readJson(req);
  const settings = await getSettings(db, user.id);
  const result = await ensureDayPlan(db, user.id, todayParam(req), settings.availableStudyMinutes);
  if (result.carried > 0) {
    await logEvent(db, {
      userId: user.id,
      kind: "planner.carried_forward",
      message: `Carried ${result.carried} task(s) forward; ${result.rescheduled} re-scheduled to today`,
      data: { carried: result.carried, rescheduled: result.rescheduled, debt: result.plan.debt },
    });
  }
  return result;
});
