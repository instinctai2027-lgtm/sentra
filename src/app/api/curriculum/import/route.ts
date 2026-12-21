import { assertSameOrigin, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { importOutline, validateOutline } from "@/lib/curriculum";
import { logEvent } from "@/lib/store";

export const runtime = "nodejs";

/**
 * Imports an outline produced by tools/curriculum_ingest.py. Nothing is trusted:
 * the payload is validated, every unit lands as needs_review=true, and a repeat
 * import of the same source file is a no-op.
 */
export const POST = route(async (req) => {
  assertSameOrigin(req);
  const db = await getDb();
  const user = await requireUser(db);
  const outline = validateOutline(await readJson(req));
  const result = await importOutline(db, user.id, outline);
  if (!result.duplicate) {
    await logEvent(db, {
      userId: user.id,
      kind: "curriculum.imported",
      message: `Imported ${outline.subject} (${outline.academicYear}): ${result.unitsCreated} units`,
      data: { documentId: result.documentId, units: result.unitsCreated, warnings: outline.warnings ?? [] },
    });
  }
  return result;
});
