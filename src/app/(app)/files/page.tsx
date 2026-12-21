import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getLang, translate } from "@/lib/i18n";
import { listFiles } from "@/lib/studyfiles";
import { FilesPanel } from "@/components/FilesPanel";
import { Card, SectionTitle } from "@/components/ui";

export const dynamic = "force-dynamic";

export default async function FilesPage() {
  const db = await getDb();
  const session = await getSessionUser(db);
  if (!session) redirect("/login");
  const lang = await getLang();
  const t = (key: Parameters<typeof translate>[1]) => translate(lang, key);
  const files = await listFiles(db, session.user.id);

  return (
    <>
      <h1 className="text-lg font-semibold text-white">{t("files")}</h1>
      <Card>
        <SectionTitle>{t("filesAdd")}</SectionTitle>
        <FilesPanel
          initial={files.map((row) => ({
            id: row.id,
            filename: row.filename,
            byteSize: row.byteSize,
            source: row.source,
            status: row.status,
            reasonAr: row.reasonAr,
          }))}
          labels={{
            title: t("files"),
            hint: t("filesHint"),
            choose: t("filesChoose"),
            drop: t("filesDrop"),
            sending: t("filesSending"),
            sent: t("filesSent"),
            failed: t("filesFailed"),
            copy: t("filesCopyLink"),
            copied: t("filesCopied"),
            open: t("filesOpen"),
            empty: t("filesEmpty"),
            fromPhone: t("filesFromPhone"),
            fromLaptop: t("filesFromLaptop"),
            pending: t("filesPending"),
            approved: t("filesApproved"),
            rejected: t("filesRejected"),
          }}
        />
      </Card>
    </>
  );
}
