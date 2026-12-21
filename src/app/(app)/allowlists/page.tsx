import { asc, eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { allowlistRules } from "@/db/schema";
import { getSessionUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getLang, translate } from "@/lib/i18n";
import { RuleEditor } from "@/components/RuleEditor";

export const dynamic = "force-dynamic";

export default async function AllowlistsPage() {
  const db = await getDb();
  const session = await getSessionUser(db);
  if (!session) redirect("/login");
  const lang = await getLang();
  const t = (key: Parameters<typeof translate>[1]) => translate(lang, key);

  const rows = await db
    .select()
    .from(allowlistRules)
    .where(eq(allowlistRules.userId, session.user.id))
    .orderBy(asc(allowlistRules.category), asc(allowlistRules.pattern));

  const categories = [
    { value: "arabic", label: t("categoryArabic") },
    { value: "english", label: t("categoryEnglish") },
    { value: "history", label: t("categoryHistory") },
    { value: "programming", label: t("categoryProgramming") },
    { value: "german", label: `${t("categoryGerman")} · ${t("categoryOptional")}` },
    { value: "cisco", label: `${t("categoryCisco")} · ${t("categoryOptional")}` },
    { value: "always", label: t("categoryAlways") },
  ];

  return (
    <>
      <div>
        <h1 className="text-lg font-semibold text-white">{t("allowlists")}</h1>
        <p className="text-xs text-mist-400">{t("tagline")}</p>
      </div>
      <RuleEditor
        mode="domain"
        rules={rows.map((row) => ({
          id: row.id,
          category: row.category,
          value: row.pattern,
          kind: row.kind,
          note: row.note,
        }))}
        categories={categories}
        labels={{
          addDomain: t("addDomain"),
          addApp: t("addApp"),
          pattern: t("pattern"),
          appMatch: t("appMatch"),
          appName: t("appNameField"),
          category: t("category"),
          remove: t("remove"),
          invalidDomain: t("invalidDomain"),
          invalidApp: t("invalidApp"),
          save: t("save"),
          empty: t("noSessions"),
        }}
      />
    </>
  );
}
