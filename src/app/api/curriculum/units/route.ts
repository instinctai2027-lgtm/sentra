import { and, eq } from "drizzle-orm";
import { curriculumUnits } from "@/db/schema";
import { assertSameOrigin, HttpError, readJson, route } from "@/lib/api";
import { isUuid, requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { logEvent } from "@/lib/store";

export const runtime = "nodejs";

/**
 * Human review of an imported unit. Only a reviewed unit may generate graded
 * questions or appear in an exam that gates an unlock.
 */
export const PATCH = route(async (req) => {
  assertSameOrigin(req);
  const db = await getDb();
  const user = await requireUser(db);
  const body = await readJson(req);
  if (!isUuid(body.unitId)) throw new HttpError(400, "invalid_unit_id");
  if (typeof body.needsReview !== "boolean") throw new HttpError(400, "missing_needs_review");

  const [updated] = await db
    .update(curriculumUnits)
    .set({ needsReview: body.needsReview })
    .where(and(eq(curriculumUnits.id, body.unitId), eq(curriculumUnits.userId, user.id)))
    .returning({ id: curriculumUnits.id, title: curriculumUnits.title, needsReview: curriculumUnits.needsReview });
  if (!updated) throw new HttpError(404, "unit_not_found");

  await logEvent(db, {
    userId: user.id,
    kind: "curriculum.reviewed",
    message: `${updated.needsReview ? "Reopened" : "Approved"} unit: ${updated.title}`,
  });
  return { unit: updated };
});
