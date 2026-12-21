import { assertSameOrigin, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { startExam } from "@/lib/exam-service";
import { parseIntInRange } from "@/lib/validation";

export const runtime = "nodejs";

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const db = await getDb();
  const user = await requireUser(db);
  const body = await readJson(req);
  const unitIds = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((item): item is string => typeof item === "string").slice(0, 200) : [];
  return startExam(db, user.id, {
    count: parseIntInRange(body.count ?? 20, 1, 50, "count"),
    currentUnitIds: unitIds(body.currentUnitIds),
    previousUnitIds: unitIds(body.previousUnitIds),
    weakUnitIds: unitIds(body.weakUnitIds),
    seed: typeof body.seed === "number" ? body.seed : undefined,
  });
});
