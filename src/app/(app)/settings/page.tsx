import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getLang, translate } from "@/lib/i18n";
import { getSettings } from "@/lib/store";
import { SettingsForm } from "@/components/SettingsForm";
import { gradeChoices } from "@/lib/grades";
import { Card, SectionTitle } from "@/components/ui";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const db = await getDb();
  const session = await getSessionUser(db);
  if (!session) redirect("/login");
  const lang = await getLang();
  const t = (key: Parameters<typeof translate>[1]) => translate(lang, key);
  const settings = await getSettings(db, session.user.id);

  return (
    <>
      <h1 className="text-lg font-semibold text-white">{t("settings")}</h1>
      <SettingsForm
        grades={gradeChoices()}
        lang={lang}
        initial={{ ...settings, stopPassphraseHash: null }}
        hasPassphrase={Boolean(settings.stopPassphraseHash)}
        labels={{
          save: t("save"),
          saved: t("saved"),
          minSession: t("minSession"),
          enforceApps: t("enforceApps"),
          blockQuic: t("blockQuic"),
          blockDoh: t("blockDoh"),
          allowSystemApps: t("allowSystemApps"),
          adBlock: t("adBlock"),
          adBlockEnabled: t("adBlock"),
          emergencyAutoEnd: t("emergencyAutoEnd"),
          stopPassphrase: t("stopPassphrase"),
          stopPassphraseHelp: t("stopPassphraseHelp"),
          duration: t("duration"),
          grade: t("gradeLabel"),
        }}
      />
      <Card>
        <SectionTitle>{t("recovery")}</SectionTitle>
        <p className="text-sm text-mist-400">
          {t("stopPassphraseHelp")} <code dir="ltr">study-lockdown stop --recovery-code</code>
        </p>
      </Card>
    </>
  );
}
