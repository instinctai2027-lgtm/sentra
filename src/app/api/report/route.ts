import { route } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { buildStudyReport, timeSeries } from "@/lib/report";
import { listSubjects } from "@/lib/report-subjects";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The study report as JSON. The screen reads the same function, so a number shown
 * on paper and a number shown on the phone can never disagree.
 */
export const GET = route(async (req) => {
  const db = await getDb();
  const user = await requireUser(db);
  const url = new URL(req.url);
  const subject = url.searchParams.get("subject") ?? "";
  const days = Math.min(365, Math.max(1, Number(url.searchParams.get("days") ?? 90) || 90));

  const subjects = await listSubjects(db, user.id);
  const chosen = subject && subjects.includes(subject) ? subject : (subjects[0] ?? "");
  const report = await buildStudyReport(db, user.id, {
    subject: chosen,
    from: new Date(Date.now() - days * 24 * 3600 * 1000),
  });
  const series = await timeSeries(db, user.id, Math.min(60, days));
  return { ...report, subjects, series, days };
});
