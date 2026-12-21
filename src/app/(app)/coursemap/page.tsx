import { redirect } from "next/navigation";
import { asc, eq } from "drizzle-orm";
import { curriculumDocuments, curriculumUnits } from "@/db/schema";
import { getSessionUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getLang, translate } from "@/lib/i18n";
import { activeMap, mapEntries, mapStatus } from "@/lib/coursemap";
import { CourseMapEditor, type MapRow } from "@/components/CourseMapEditor";
import { Card, SectionTitle } from "@/components/ui";

export const dynamic = "force-dynamic";

export default async function CourseMapPage({
  searchParams,
}: {
  searchParams: Promise<{ subject?: string }>;
}) {
  const db = await getDb();
  const session = await getSessionUser(db);
  if (!session) redirect("/login");
  const lang = await getLang();
  const t = (key: Parameters<typeof translate>[1]) => translate(lang, key);
  const params = await searchParams;

  const documents = await db
    .select({ subject: curriculumDocuments.subject })
    .from(curriculumDocuments)
    .where(eq(curriculumDocuments.userId, session.user.id));
  const subjects = Array.from(new Set(documents.map((row) => row.subject))).sort();
  const subject = params.subject && subjects.includes(params.subject) ? params.subject : (subjects[0] ?? "");
  const academicYear = "2026-2027";

  // One round trip each, issued together: a chain of awaits is a chain of network hops.
  const [status, map] = await Promise.all([
    subject ? mapStatus(db, session.user.id, subject, academicYear) : Promise.resolve(null),
    subject ? activeMap(db, session.user.id, subject, academicYear) : Promise.resolve(null),
  ]);
  const entries = map ? await mapEntries(db, map.id) : [];

  const bookUnits = subject
    ? await db
        .select({ title: curriculumUnits.title, kind: curriculumUnits.kind })
        .from(curriculumUnits)
        .where(eq(curriculumUnits.userId, session.user.id))
        .orderBy(asc(curriculumUnits.ordinal))
    : [];
  const initial: MapRow[] =
    entries.length > 0
      ? entries.map((entry) => ({
          title: entry.lessonTitle ? `${entry.unitTitle} - ${entry.lessonTitle}` : entry.unitTitle,
          examScope: entry.examScope,
        }))
      : bookUnits.filter((unit) => unit.kind === "lesson").map((unit) => ({ title: unit.title, examScope: true }));

  return (
    <>
      <h1 className="text-lg font-semibold text-white">{t("courseMap")}</h1>
      <Card>
        <SectionTitle>{subject || t("courseMap")}</SectionTitle>
        <CourseMapEditor
          subject={subject}
          academicYear={academicYear}
          source={status?.source === "official" ? "official" : "provisional"}
          initial={initial}
          labels={{
            hint: t("courseMapHint"),
            save: t("save"),
            saved: t("saved"),
            failed: t("courseMapFailed"),
            up: t("courseMapUp"),
            down: t("courseMapDown"),
            examScope: t("courseMapExamScope"),
            provisional: t("courseMapProvisional"),
            official: t("courseMapOfficial"),
            empty: t("courseMapEmpty"),
          }}
        />
      </Card>
    </>
  );
}
