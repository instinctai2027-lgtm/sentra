/**
 * Deterministic planner and debt ledger.
 *
 * This module is the source of truth for what a day requires. The AI layer may
 * recommend, but nothing here is decided by a model: given the same tasks it
 * always produces the same plan, and it never drops an unfinished task.
 */

export type TaskKind = "study" | "revision" | "exam";
export type TaskStatus = "pending" | "done" | "skipped";

export type PlanTask = {
  id: string;
  unitId: string | null;
  title: string;
  kind: TaskKind;
  mandatory: boolean;
  assignedDate: string;
  scheduledDate: string;
  estimatedMinutes: number;
  priority: number;
  status: TaskStatus;
  mastery?: number;
};

export type PlanInput = {
  today: string;
  tasks: PlanTask[];
  availableMinutes: number;
  maxDailyMinutes?: number;
  perDayCapacityMinutes?: number;
};

export type PlannedTask = PlanTask & { overdueDays: number; reason: string | null };

export type DayPlan = {
  date: string;
  tasks: PlannedTask[];
  deferred: (PlannedTask & { suggestedDate: string })[];
  totalMinutes: number;
  deferredMinutes: number;
  overloaded: boolean;
  recoveryDays: number;
  debt: { tasks: number; minutes: number; overdueMandatory: number; overdueExams: number };
};

const DEFAULT_MAX_DAILY = 180;

function dayNumber(date: string): number {
  return Math.floor(new Date(`${date}T00:00:00Z`).getTime() / 86_400_000);
}

function addDays(date: string, days: number): string {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}

export function overdueDays(task: PlanTask, today: string): number {
  return Math.max(0, dayNumber(today) - dayNumber(task.assignedDate));
}

/** Ranking: overdue mandatory lessons, overdue exams, weak revision, today's mandatory, enrichment. */
export function rank(task: PlanTask, today: string): number {
  const overdue = overdueDays(task, today) > 0;
  if (overdue && task.mandatory && task.kind === "study") return 0;
  if (overdue && task.kind === "exam") return 1;
  if (task.kind === "revision" && (task.mastery ?? 100) < 60) return 2;
  if (task.mandatory) return 3;
  return 4;
}

export function computeDebt(tasks: PlanTask[], today: string) {
  const open = tasks.filter((task) => task.status === "pending");
  const overdue = open.filter((task) => overdueDays(task, today) > 0);
  return {
    tasks: overdue.length,
    minutes: overdue.reduce((sum, task) => sum + task.estimatedMinutes, 0),
    overdueMandatory: overdue.filter((task) => task.mandatory && task.kind === "study").length,
    overdueExams: overdue.filter((task) => task.kind === "exam").length,
  };
}

/**
 * Builds today's plan. Highest-priority work fills the day up to the cap; the
 * rest is spread over following days with a suggested date and never discarded.
 */
export function buildDayPlan(input: PlanInput): DayPlan {
  const cap = Math.min(input.maxDailyMinutes ?? DEFAULT_MAX_DAILY, Math.max(0, input.availableMinutes));
  const perDay = Math.max(30, input.perDayCapacityMinutes ?? cap);
  const open = input.tasks
    .filter((task) => task.status === "pending")
    .map<PlannedTask>((task) => {
      const days = overdueDays(task, input.today);
      return {
        ...task,
        overdueDays: days,
        reason: days > 0 ? `assigned ${task.assignedDate}, ${days} day(s) overdue` : null,
      };
    })
    .sort((a, b) => {
      const byRank = rank(a, input.today) - rank(b, input.today);
      if (byRank !== 0) return byRank;
      if (a.assignedDate !== b.assignedDate) return a.assignedDate < b.assignedDate ? -1 : 1;
      return b.priority - a.priority;
    });

  const scheduled: PlannedTask[] = [];
  const deferred: (PlannedTask & { suggestedDate: string })[] = [];
  let minutes = 0;
  let recoveryCursor = 0;
  let recoveryFill = 0;

  for (const task of open) {
    const fits = minutes + task.estimatedMinutes <= cap;
    if (fits && deferred.length === 0) {
      scheduled.push(task);
      minutes += task.estimatedMinutes;
      continue;
    }
    // Everything after the first task that does not fit is deferred, so a lower
    // priority task can never jump ahead of an overdue one.
    // A single task larger than a whole day still belongs on the next day, not
    // two days out, so only overflow past an already-filled day moves the cursor.
    if (recoveryFill > 0 && recoveryFill + task.estimatedMinutes > perDay) {
      recoveryCursor += 1;
      recoveryFill = 0;
    }
    recoveryFill += task.estimatedMinutes;
    deferred.push({ ...task, suggestedDate: addDays(input.today, recoveryCursor + 1) });
  }

  const debt = computeDebt(input.tasks, input.today);
  const deferredMinutes = deferred.reduce((sum, task) => sum + task.estimatedMinutes, 0);
  return {
    date: input.today,
    tasks: scheduled,
    deferred,
    totalMinutes: minutes,
    deferredMinutes,
    overloaded: deferred.length > 0,
    recoveryDays: deferred.length > 0 ? recoveryCursor + 1 : 0,
    debt,
  };
}

export type UnlockState = { eligible: boolean; missing: string[] };

/**
 * Unlock needs every mandatory task for today, every overdue mandatory task, the
 * required exam passed, and mandatory weak-topic revision. A day is only complete
 * when the ledger is clear, not when the clock passes midnight.
 */
export function unlockEligibility(
  plan: DayPlan,
  options: { examPassed: boolean; requiredRevisionDone: boolean; today: string },
): UnlockState {
  const missing: string[] = [];
  const mandatoryOpen = plan.tasks.filter((task) => task.mandatory && task.status === "pending");
  const overdueOpen = plan.deferred.filter((task) => task.mandatory);
  const exams = [...plan.tasks, ...plan.deferred].filter((task) => task.kind === "exam" && task.status === "pending");

  if (overdueOpen.length > 0) missing.push(`${overdueOpen.length} overdue mandatory task(s)`);
  if (mandatoryOpen.length > 0) missing.push(`${mandatoryOpen.length} mandatory task(s) today`);
  if (exams.length > 0 || !options.examPassed) {
    if (!options.examPassed) missing.push("required exam not passed");
  }
  if (!options.requiredRevisionDone) missing.push("mandatory weak-topic revision");

  return { eligible: missing.length === 0, missing };
}
