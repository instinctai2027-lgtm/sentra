import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getLang, translate } from "@/lib/i18n";
import { buildStudyReport, timeSeries } from "@/lib/report";
import { listSubjects } from "@/lib/report-subjects";
import { Badge, Card, SectionTitle, Stat } from "@/components/ui";
import { PrintButton } from "@/components/PrintButton";

export const dynamic = "force-dynamic";

const RANGE_DAYS = 90;

export default async function ReportPage({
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

  const [subjects, series] = await Promise.all([
    listSubjects(db, session.user.id),
    timeSeries(db, session.user.id, 14),
  ]);
  const subject = params.subject && subjects.includes(params.subject) ? params.subject : (subjects[0] ?? "");
  const report = await buildStudyReport(db, session.user.id, {
    subject,
    from: new Date(Date.now() - RANGE_DAYS * 24 * 3600 * 1000),
  });
  const maxDay = Math.max(1, ...series.map((row) => row.minutes));
  const maxSubject = Math.max(1, ...report.timeBySubject.map((row) => row.minutes));
  const totalMinutes = report.timeBySubject.reduce((sum, row) => sum + row.minutes, 0);

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-white">{t("report")}</h1>
          <p className="mt-1 text-xs text-mist-400">
            {t("reportFor")} {subject || t("reportAllSubjects")} · {report.generatedAt.slice(0, 10)}
          </p>
        </div>
        <PrintButton label={t("reportPrint")} />
      </div>

      <p className="text-xs text-mist-400">{t("reportHint")}</p>

      {subjects.length > 1 ? (
        <div className="no-print flex gap-1.5 overflow-x-auto pb-1">
          {subjects.map((name) => (
            <Link
              key={name}
              href={`/report?subject=${encodeURIComponent(name)}`}
              className={`whitespace-nowrap rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                name === subject
                  ? "border-accent/50 bg-accent/15 text-white"
                  : "border-white/10 bg-white/[0.03] text-mist-200 hover:border-accent/40"
              }`}
            >
              {name}
            </Link>
          ))}
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label={t("reportEvidence")} value={report.evidence.attempts} hint={t("reportAttempts")} />
        <Stat label={t("reportAccuracy")} value={report.evidence.questionsAnswered} hint={t("answered")} />
        <Stat label={t("sessionHistory")} value={report.evidence.sessions} />
        <Stat label={t("reportTimeSubject")} value={`${totalMinutes} ${t("reportMinutes")}`} />
      </div>

      {report.notEnoughData.length > 0 ? (
        <Card>
          <SectionTitle>{t("reportNotEnough")}</SectionTitle>
          <ul className="space-y-1.5 text-sm text-mist-200">
            {report.notEnoughData.map((line) => (
              <li key={line}>• {line}</li>
            ))}
          </ul>
        </Card>
      ) : null}

      <Card>
        <SectionTitle>{t("reportWeak")}</SectionTitle>
        {report.weak.length === 0 ? (
          <p className="text-sm text-mist-400">{t("reportNoWeak")}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-[11px] uppercase tracking-wide text-mist-400">
                  <th className="py-1 text-start">#</th>
                  <th className="py-1 text-start">{t("curriculum")}</th>
                  <th className="py-1 text-start">{t("reportAccuracy")}</th>
                  <th className="py-1 text-start">{t("reportAttempts")}</th>
                  <th className="py-1 text-start">{t("reportMastery")}</th>
                </tr>
              </thead>
              <tbody>
                {report.weak.map((row, index) => (
                  <tr key={row.unitId} className="border-t border-white/5">
                    <td className="py-2 text-mist-400">{index + 1}</td>
                    <td className="py-2 text-white">{row.title}</td>
                    <td className="py-2 tabular-nums text-bad">{Math.round(row.accuracy * 100)}%</td>
                    <td className="py-2 tabular-nums text-mist-200">
                      {row.attempts} ({row.wrong} {t("reportWrongTimes")})
                    </td>
                    <td className="py-2 tabular-nums text-mist-200">{row.mastery}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Card>
        <SectionTitle>{t("reportStrong")}</SectionTitle>
        {report.strong.length === 0 ? (
          <p className="text-sm text-mist-400">{t("reportNoStrong")}</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {report.strong.map((row) => (
              <li key={row.unitId} className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-white">{row.title}</span>
                <span className="flex items-center gap-2 text-xs text-mist-400">
                  <Badge tone="good">
                    {t("reportMastery")} {row.mastery}%
                  </Badge>
                  <span className="tabular-nums">
                    {row.correct}/{row.attempts} {t("reportAttempts")}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card>
        <SectionTitle>{t("reportRepeated")}</SectionTitle>
        {report.repeated.length === 0 ? (
          <p className="text-sm text-mist-400">{t("reportNoRepeated")}</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {report.repeated.map((row) => (
              <li key={row.questionId} className="flex flex-wrap items-start justify-between gap-2">
                <span className="max-w-[46rem] text-mist-200">{row.prompt}</span>
                <Badge tone="warn">
                  {t("reportWrongTimes")} {row.wrongTimes}
                </Badge>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card>
        <SectionTitle>{t("reportNext")}</SectionTitle>
        {report.nextActions.length === 0 ? (
          <p className="text-sm text-mist-400">{t("reportNoActions")}</p>
        ) : (
          <ol className="space-y-2 text-sm">
            {report.nextActions.map((action) => (
              <li key={`${action.unitId}-${action.priority}`} className="flex flex-wrap items-baseline gap-2">
                <span className="text-mist-400">{action.priority}.</span>
                <span className="text-white">{action.title}</span>
                <span className="text-xs text-mist-400">{action.reasonAr}</span>
                <Badge tone="accent">
                  {action.estimatedMinutes} {t("reportMinutes")}
                </Badge>
              </li>
            ))}
          </ol>
        )}
      </Card>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <SectionTitle>{t("reportTimeSubject")}</SectionTitle>
          {report.timeBySubject.length === 0 ? (
            <p className="text-sm text-mist-400">{t("noSessions")}</p>
          ) : (
            <ul className="space-y-2">
              {report.timeBySubject.map((row) => (
                <li key={row.subject}>
                  <div className="mb-1 flex items-center justify-between text-xs">
                    <span className="text-mist-200">{row.subject}</span>
                    <span className="tabular-nums text-mist-400">
                      {row.minutes} {t("reportMinutes")}
                    </span>
                  </div>
                  <div className="h-2 w-full overflow-hidden rounded-full bg-white/5">
                    <div
                      className="h-full rounded-full bg-accent"
                      style={{ width: `${Math.max(4, (row.minutes / maxSubject) * 100)}%` }}
                    />
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <SectionTitle>{t("reportTimeDay")}</SectionTitle>
          {series.length === 0 ? (
            <p className="text-sm text-mist-400">{t("noSessions")}</p>
          ) : (
            <div className="flex h-32 items-end gap-1.5">
              {series.map((day) => (
                <div key={day.day} className="flex flex-1 flex-col items-center gap-1">
                  <div
                    className="w-full rounded-t bg-gradient-to-t from-accent/40 to-accent"
                    style={{ height: `${Math.max(3, (day.minutes / maxDay) * 100)}%` }}
                    title={`${day.day}: ${day.minutes} ${t("reportMinutes")}`}
                  />
                  <span className="text-[9px] text-mist-400">{day.day.slice(5)}</span>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      <Card>
        <SectionTitle>{t("reportFinish")}</SectionTitle>
        {report.projectedFinish.length === 0 ? (
          <p className="text-sm text-mist-400">{t("noCurriculum")}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-[11px] uppercase tracking-wide text-mist-400">
                  <th className="py-1 text-start">{t("reportSubject")}</th>
                  <th className="py-1 text-start">{t("reportRemaining")}</th>
                  <th className="py-1 text-start">{t("reportPace")}</th>
                  <th className="py-1 text-start">{t("reportWeeks")}</th>
                  <th className="py-1 text-start">{t("reportFinish")}</th>
                </tr>
              </thead>
              <tbody>
                {report.projectedFinish.map((row) => (
                  <tr key={row.subject} className="border-t border-white/5">
                    <td className="py-2 text-white">
                      {row.subject}
                      {row.noteAr ? <p className="mt-0.5 text-[11px] text-mist-400">{row.noteAr}</p> : null}
                    </td>
                    <td className="py-2 tabular-nums text-mist-200">{row.remainingLessons}</td>
                    <td className="py-2 tabular-nums text-mist-200">{row.pacePerWeek}</td>
                    <td className="py-2 tabular-nums text-mist-200">{row.weeks}</td>
                    <td className="py-2 tabular-nums text-white">{row.date}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {report.integrityEvents.length > 0 ? (
        <Card>
          <SectionTitle>{t("reportIntegrity")}</SectionTitle>
          <ul className="space-y-1.5 text-sm text-mist-200">
            {report.integrityEvents.map((event, index) => (
              <li key={`${event.at}-${index}`}>
                {event.at.slice(0, 16).replace("T", " ")} · {event.message}
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </>
  );
}
