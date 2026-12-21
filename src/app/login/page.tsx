import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getLang, translate } from "@/lib/i18n";
import { LoginForm } from "@/components/LoginForm";

export const dynamic = "force-dynamic";

export default async function LoginPage() {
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
            <p className="text-xs text-mist-400">{t("tagline")}</p>
          </div>
        </div>
        <h2 className="mb-1 text-xl font-semibold text-white">{t("loginTitle")}</h2>
        <p className="mb-6 text-sm text-mist-400">{t("loginSubtitle")}</p>
        <LoginForm
          labels={{
            email: t("email"),
            password: t("password"),
            submit: t("signIn"),
            invalid: t("invalidCredentials"),
          }}
        />
        <p className="mt-5 text-xs text-mist-400">
          {t("noAccount")} <a className="text-accent" href="/signup">{t("signupSubmit")}</a>
        </p>
      </div>
    </main>
  );
}
