import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { formatDateTime, formatDuration } from "@/lib/format";
import { getLang, translate } from "@/lib/i18n";
import { recentSessions, summarizeSessions } from "@/lib/store";
import { Badge, Card, SectionTitle, Stat } from "@/components/ui";

export const dynamic = "force-dynamic";

export default async function StatsPage() {
  const db = await getDb();
  const session = await getSessionUser(db);
  if (!session) redirect("/login");
  const lang = await getLang();
  const t = (key: Parameters<typeof translate>[1]) => translate(lang, key);

  const rows = await recentSessions(db, session.user.id, 200);
  const stats = summarizeSessions(rows);
  const max = Math.max(1, ...stats.daily.map((day) => day.seconds));

  return (
    <>
      <h1 className="text-lg font-semibold text-white">{t("statistics")}</h1>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t("todayStudy")} value={formatDuration(stats.todaySeconds)} />
        <Stat label={t("weekStudy")} value={formatDuration(stats.weekSeconds)} />
        <Stat label={t("streak")} value={`${stats.streakDays} ${t("days")}`} />
        <Stat label={t("sessionHistory")} value={stats.sessionCount} />
      </div>

      <Card>
        <SectionTitle>{t("weekStudy")}</SectionTitle>
        <div className="flex h-40 items-end gap-2">
          {stats.daily.map((day) => (
            <div key={day.day} className="flex flex-1 flex-col items-center gap-1">
              <div
                className="w-full rounded-t-md bg-gradient-to-t from-accent/40 to-accent"
                style={{ height: `${Math.max(3, (day.seconds / max) * 100)}%` }}
                title={formatDuration(day.seconds)}
              />
              <span className="text-[10px] text-mist-400">{day.day.slice(5)}</span>
            </div>
          ))}
        </div>
      </Card>

      <Card>
        <SectionTitle>{t("sessionHistory")}</SectionTitle>
        {rows.length === 0 ? (
          <p className="text-sm text-mist-400">{t("noSessions")}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-[11px] uppercase tracking-wide text-mist-400">
                  <th className="py-1 text-start">{t("started")}</th>
                  <th className="py-1 text-start">{t("category")}</th>
                  <th className="py-1 text-start">{t("timer")}</th>
                  <th className="py-1 text-start">{t("status")}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const seconds =
                    row.enforcedSeconds > 0
                      ? row.enforcedSeconds
                      : row.endedAt
                        ? Math.max(
                            0,
                            Math.round((new Date(row.endedAt).getTime() - new Date(row.startedAt).getTime()) / 1000),
                          )
                        : 0;
                  return (
                    <tr key={row.id} className="border-t border-white/5">
                      <td className="py-1.5 text-xs text-mist-400">{formatDateTime(row.startedAt, lang)}</td>
                      <td className="py-1.5">{row.category}</td>
                      <td className="py-1.5 tabular-nums">{formatDuration(seconds)}</td>
                      <td className="py-1.5">
                        <Badge
                          tone={
                            row.status === "active"
                              ? "good"
                              : row.status === "completed"
                                ? "accent"
                                : row.status === "failed"
                                  ? "bad"
                                  : "neutral"
                          }
                        >
                          {row.status}
                        </Badge>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
