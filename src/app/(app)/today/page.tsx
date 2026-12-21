import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { getLang, translate } from "@/lib/i18n";
import { ensureDayPlan, openTasks } from "@/lib/plans";
import { latestAttempt } from "@/lib/exam-service";
import { getSettings } from "@/lib/store";
import { unlockEligibility } from "@/lib/planner";
import { Badge, Card, SectionTitle } from "@/components/ui";
import { PlanBoard } from "@/components/PlanBoard";

export const dynamic = "force-dynamic";

function today(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Cairo" }).format(new Date());
}

function unlockReason(t: (key: Parameters<typeof translate>[1]) => string, code: string): string {
  const [name, count] = code.split(":");
  if (name === "overdue") return `${count} ${t("unlockOverdue")}`;
  if (name === "today") return `${count} ${t("unlockToday")}`;
  if (name === "exam") return t("unlockExam");
  return t("unlockRevision");
}

export default async function TodayPage() {
  const db = await getDb();
  const session = await getSessionUser(db);
  if (!session) redirect("/login");
  const lang = await getLang();
  const t = (key: Parameters<typeof translate>[1]) => translate(lang, key);

  const settings = await getSettings(db, session.user.id);
  const day = today();
  // The plan write comes first because the task list below it depends on it; the
  // last attempt does not, so it is fetched alongside instead of after.
  const [{ plan, carried, rescheduled }, attempt] = await Promise.all([
    ensureDayPlan(db, session.user.id, day, settings.availableStudyMinutes),
    latestAttempt(db, session.user.id),
  ]);
  const rows = await openTasks(db, session.user.id);
  const unlock = unlockEligibility(plan, {
    examPassed: Boolean(attempt?.passed),
    requiredRevisionDone: true,
    today: day,
  });

  const toTask = (row: (typeof rows)[number]) => ({
    id: row.id,
    title: `${row.kind} · ${row.estimatedMinutes} ${t("minutes")}`,
    kind: row.kind,
    assignedDate: String(row.assignedDate),
    planDate: String(row.planDate),
    estimatedMinutes: row.estimatedMinutes,
    overdue: String(row.assignedDate) < day,
    reason: row.overdueReason ?? null,
  });
  const scheduledIds = new Set(plan.tasks.map((task) => task.id));
  const scheduled = rows.filter((row) => scheduledIds.has(row.id)).map(toTask);
  const deferred = rows.filter((row) => !scheduledIds.has(row.id)).map(toTask);

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-lg font-semibold text-white">{t("today")}</h1>
        <Badge tone={unlock.eligible ? "good" : "warn"}>{unlock.eligible ? t("unlockReady") : t("unlockBlocked")}</Badge>
      </div>

      <Card>
        <SectionTitle>{t("plan")}</SectionTitle>
        <div className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
          <div>
            <p className="label">{t("debt")}</p>
            <p className="mt-1 text-lg text-white tabular-nums">{plan.debt.tasks}</p>
          </div>
          <div>
            <p className="label">{t("todayStudy")}</p>
            <p className="mt-1 text-lg text-white tabular-nums">
              {plan.totalMinutes} {t("minutes")}
            </p>
          </div>
          <div>
            <p className="label">{t("carried")}</p>
            <p className="mt-1 text-lg text-white tabular-nums">{carried}</p>
          </div>
          <div>
            <p className="label">{t("rescheduled")}</p>
            <p className="mt-1 text-lg text-white tabular-nums">{rescheduled}</p>
          </div>
        </div>
        {unlock.missing.length > 0 ? (
          <ul className="mt-3 space-y-1 text-xs text-warn">
            {unlock.missing.map((item) => (
              <li key={item}>• {unlockReason(t, item)}</li>
            ))}
          </ul>
        ) : null}
      </Card>

      <PlanBoard
        tasks={scheduled}
        deferred={deferred}
        labels={{
          done: t("markDone"),
          addTask: t("addTask"),
          minutes: t("minutes"),
          empty: t("noTasks"),
          carried: t("carried"),
          dueToday: t("dueToday"),
          overdue: t("overdue"),
        }}
      />
    </>
  );
}
