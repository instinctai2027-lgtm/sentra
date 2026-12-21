import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getLang, translate } from "@/lib/i18n";
import { LangToggle } from "@/components/LangToggle";
import { LogoutButton } from "@/components/LogoutButton";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const db = await getDb();
  const [session, lang] = await Promise.all([getSessionUser(db), getLang()]);
  if (!session) redirect("/login");
  const t = (key: Parameters<typeof translate>[1]) => translate(lang, key);

  const nav = [
    { href: "/", label: t("dashboard") },
    { href: "/today", label: t("today") },
    { href: "/curriculum", label: t("curriculum") },
    { href: "/files", label: t("files") },
    { href: "/coursemap", label: t("courseMap") },
    { href: "/allowlists", label: t("allowlists") },
    { href: "/apps", label: t("applications") },
    { href: "/stats", label: t("statistics") },
    { href: "/report", label: t("report") },
    { href: "/senna", label: t("senna") },
    { href: "/agent", label: t("agent") },
    { href: "/settings", label: t("settings") },
  ];

  return (
    <div className="mx-auto max-w-6xl px-4 py-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="grid h-9 w-9 place-items-center rounded-xl bg-accent/20 text-base">🔒</div>
          <div>
            <p className="text-sm font-semibold text-white">{t("appName")}</p>
            <p className="text-[11px] text-mist-400">{session.user.email}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <LangToggle current={lang} />
          <LogoutButton label={t("signOut")} />
        </div>
      </header>

      <nav className="mt-5 flex gap-1.5 overflow-x-auto pb-1">
        {nav.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            className="whitespace-nowrap rounded-lg border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs font-medium text-mist-200 transition hover:border-accent/40 hover:text-white"
          >
            {item.label}
          </Link>
        ))}
      </nav>

      <main className="mt-5 space-y-5">{children}</main>
    </div>
  );
}
