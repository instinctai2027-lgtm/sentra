import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { formatDateTime, formatDuration } from "@/lib/format";
import { getLang, translate } from "@/lib/i18n";
import { countEnabled } from "@/lib/seed";
import { activeSession, getSettings, latestAgent, recentSessions, summarizeSessions } from "@/lib/store";
import { Badge, Card, SectionTitle, Stat } from "@/components/ui";
import { SessionPanel } from "@/components/SessionPanel";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const db = await getDb();
  const session = await getSessionUser(db);
  if (!session) redirect("/login");
  const lang = await getLang();
  const t = (key: Parameters<typeof translate>[1]) => translate(lang, key);

  const [agent, current, settings, counts, recent] = await Promise.all([
    latestAgent(db, session.user.id),
    activeSession(db, session.user.id),
    getSettings(db, session.user.id),
    countEnabled(db, session.user.id),
    recentSessions(db, session.user.id, 60),
  ]);
  const stats = summarizeSessions(recent);
  const lastSeen = agent?.lastSeenAt ? new Date(agent.lastSeenAt).getTime() : 0;
  const online = Boolean(lastSeen && Date.now() - lastSeen < 90_000);
  const status = agent?.status ?? null;

  return (
    <>
      <SessionPanel
        session={
          current
            ? {
                id: current.id,
                category: current.category,
                status: current.status,
                startedAt: new Date(current.startedAt).toISOString(),
                plannedMinutes: current.plannedMinutes,
              }
            : null
        }
        agentOnline={online}
        defaultMinutes={settings.defaultSessionMinutes}
        hasPassphrase={Boolean(settings.stopPassphraseHash)}
        labels={{
          start: t("startSession"),
          stop: t("stopSession"),
          category: t("category"),
          duration: t("duration"),
          minutes: t("minutes"),
          active: t("sessionActive"),
          idle: t("sessionIdle"),
          timer: t("timer"),
          passphrase: t("stopPassphrase"),
          passphraseHint: t("stopPassphraseHelp"),
          earlyStop: t("earlyStopNeedsPassphrase"),
          waiting: t("pending"),
          categories: [
            { value: "arabic", label: t("categoryArabic") },
            { value: "english", label: t("categoryEnglish") },
            { value: "history", label: t("categoryHistory") },
            { value: "programming", label: t("categoryProgramming") },
            { value: "german", label: `${t("categoryGerman")} · ${t("categoryOptional")}` },
            { value: "cisco", label: `${t("categoryCisco")} · ${t("categoryOptional")}` },
          ],
        }}
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t("todayStudy")} value={formatDuration(stats.todaySeconds)} />
        <Stat label={t("weekStudy")} value={formatDuration(stats.weekSeconds)} />
        <Stat label={t("streak")} value={`${stats.streakDays} ${t("days")}`} />
        <Stat label={t("allowedSites")} value={counts.domains} hint={`${counts.apps} ${t("allowedApps")}`} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <SectionTitle action={<Badge tone={online ? "good" : "bad"}>{online ? t("connected") : t("offline")}</Badge>}>
            {t("agentStatus")}
          </SectionTitle>
          {agent ? (
            <div className="space-y-2 text-sm">
              <p className="text-white">{agent.name}</p>
              <p className="text-xs text-mist-400">
                {t("lastSeen")}: {agent.lastSeenAt ? formatDateTime(agent.lastSeenAt, lang) : t("neverSeen")}
              </p>
              <div className="flex flex-wrap gap-1.5 pt-1">
                <Badge tone={status?.firewall?.active ? "good" : "neutral"}>
                  firewall {status?.firewall?.active ? "on" : "off"}
                </Badge>
                <Badge tone={status?.dns?.active ? "good" : "neutral"}>dns {status?.dns?.active ? "on" : "off"}</Badge>
                <Badge tone={status?.apps?.active ? "good" : "neutral"}>apps {status?.apps?.active ? "on" : "off"}</Badge>
                <Badge tone={status?.policies?.applied ? "good" : "neutral"}>
                  policies {status?.policies?.applied ? "on" : "off"}
                </Badge>
              </div>
              {status?.lastError ? <p className="pt-1 text-xs text-bad">{status.lastError}</p> : null}
            </div>
          ) : (
            <p className="text-sm text-mist-400">
              {t("noAgent")}{" "}
              <Link href="/agent" className="text-accent underline">
                {t("pairing")}
              </Link>
            </p>
          )}
        </Card>

        <Card>
          <SectionTitle action={<Link href="/stats" className="text-xs text-accent">{t("statistics")}</Link>}>
            {t("sessionHistory")}
          </SectionTitle>
          {recent.length === 0 ? (
            <p className="text-sm text-mist-400">{t("noSessions")}</p>
          ) : (
            <ul className="space-y-2 text-sm">
              {recent.slice(0, 5).map((row) => (
                <li key={row.id} className="flex items-center justify-between gap-3 border-b border-white/5 pb-2">
                  <span className="text-mist-200">{row.category}</span>
                  <span className="text-xs text-mist-400">{formatDateTime(row.startedAt, lang)}</span>
                  <Badge tone={row.status === "active" ? "good" : row.status === "completed" ? "accent" : "neutral"}>
                    {row.status}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
