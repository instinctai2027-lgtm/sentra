import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { listCurriculum } from "@/lib/curriculum";
import { getLang, translate } from "@/lib/i18n";
import { Badge, Card, SectionTitle } from "@/components/ui";
import { CurriculumImport } from "@/components/CurriculumImport";
import { UnitReview } from "@/components/UnitReview";

export const dynamic = "force-dynamic";

export default async function CurriculumPage() {
  const db = await getDb();
  const session = await getSessionUser(db);
  if (!session) redirect("/login");
  const lang = await getLang();
  const t = (key: Parameters<typeof translate>[1]) => translate(lang, key);
  const { documents, units } = await listCurriculum(db, session.user.id);

  return (
    <>
      <h1 className="text-lg font-semibold text-white">{t("curriculum")}</h1>

      <CurriculumImport
        labels={{ title: t("importOutline"), hint: t("importHint"), submit: t("import"), error: t("importError") }}
      />

      {documents.length === 0 ? (
        <Card>
          <p className="text-sm text-mist-400">{t("noCurriculum")}</p>
        </Card>
      ) : (
        documents.map((document) => {
          const own = units.filter((unit) => unit.documentId === document.id);
          const reviewed = own.filter((unit) => !unit.needsReview).length;
          return (
            <Card key={document.id}>
              <SectionTitle
                action={
                  <Badge tone={reviewed === own.length ? "good" : "warn"}>
                    {reviewed}/{own.length} {t("reviewed")}
                  </Badge>
                }
              >
                {document.subject} · {document.academicYear}
              </SectionTitle>
              <p className="mb-2 text-xs text-mist-400" dir="ltr">
                {document.sourceFilename} · {document.pageCount} {t("pages")}
              </p>
              <ul className="divide-y divide-white/5">
                {own.map((unit) => (
                  <li key={unit.id} className="flex items-center justify-between gap-3 py-1.5">
                    <div className="min-w-0" style={{ paddingInlineStart: unit.parentId ? "16px" : "0" }}>
                      <p className="truncate text-sm text-mist-200">
                        {unit.kind === "chapter" ? "▸ " : "· "}
                        {unit.title}
                      </p>
                      <p className="text-[11px] text-mist-400" dir="ltr">
                        p{unit.pageStart}-{unit.pageEnd} · {t("confidence")} {unit.confidence}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <Badge tone={unit.needsReview ? "warn" : "good"}>
                        {unit.needsReview ? t("needsReview") : t("reviewed")}
                      </Badge>
                      <UnitReview unitId={unit.id} needsReview={unit.needsReview} approve={t("approve")} reopen={t("reopen")} />
                    </div>
                  </li>
                ))}
              </ul>
            </Card>
          );
        })
      )}
    </>
  );
}
