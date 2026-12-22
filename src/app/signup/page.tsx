import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getLang, translate } from "@/lib/i18n";
import { SignupForm } from "@/components/SignupForm";
import { gradeChoices } from "@/lib/grades";

export const dynamic = "force-dynamic";

export default async function SignupPage() {
  const db = await getDb();
  if (await getSessionUser(db)) redirect("/");
  const lang = await getLang();
  const t = (key: Parameters<typeof translate>[1]) => translate(lang, key);

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col justify-center px-5 py-10">
      <div className="card p-7">
        <div className="mb-6 flex items-center gap-3">
          <div className="grid h-10 w-10 place-items-center rounded-xl bg-accent/20 text-lg">🔒</div>
          <div>
            <h1 className="text-lg font-semibold text-white">{t("appName")}</h1>
            <p className="text-xs text-mist-400">{t("signupIntro")}</p>
          </div>
        </div>
        <SignupForm
          grades={gradeChoices()}
          lang={lang}
          labels={{
            email: t("email"),
            grade: t("grade"),
            gradePlaceholder: t("gradePlaceholder"),
            gradeRequired: t("gradeRequired"),
            trackRequired: t("trackRequired"),
            password: t("password"),
            submit: t("signupSubmit"),
            codeTitle: t("activationTitle"),
            codeHelp: t("activationHelp"),
            copy: t("copy"),
            copied: t("copied"),
            continue: t("continueToDashboard"),
            failed: t("signupFailed"),
            emailTaken: t("signupEmailTaken"),
            passwordShort: t("signupPasswordShort"),
          }}
        />
        <p className="mt-5 text-xs text-mist-400">
          {t("haveAccount")} <a className="text-accent" href="/login">{t("signIn")}</a>
        </p>
      </div>
    </main>
  );
}
