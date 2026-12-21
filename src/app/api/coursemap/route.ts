import { assertSameOrigin, HttpError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { logEvent } from "@/lib/store";
import { activeMap, mapEntries, mapStatus, saveCourseMap, validateCourseMap } from "@/lib/coursemap";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The current map for one subject, or the provisional state when there is none. */
export const GET = route(async (req) => {
  const db = await getDb();
  const user = await requireUser(db);
  const params = new URL(req.url).searchParams;
  const subject = (params.get("subject") ?? "").trim();
  const academicYear = (params.get("year") ?? "2026-2027").trim();
  if (!subject) throw new HttpError(400, "missing_subject");
  const status = await mapStatus(db, user.id, subject, academicYear);
  const map = await activeMap(db, user.id, subject, academicYear);
  const entries = map ? await mapEntries(db, map.id) : [];
  return { status, entries };
});

/**
 * Saves the map for a subject: the array order is the study order, and each entry
 * carries whether it is in the exam scope. Re-saving replaces the previous map, and
 * entries are matched to real lesson ids so the question bank stays attached.
 */
export const POST = route(async (req) => {
  assertSameOrigin(req);
  const db = await getDb();
  const user = await requireUser(db);
  const input = validateCourseMap(await readJson(req));
  const status = await saveCourseMap(db, user.id, input);
  await logEvent(db, {
    userId: user.id,
    kind: "coursemap.saved",
    message: `Course map for ${input.subject} saved (${input.source}): ${status.entries} entries, ${status.matched} matched`,
  });
  return { status };
});
