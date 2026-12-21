import { and, asc, eq } from "drizzle-orm";
import { planTasks } from "@/db/schema";
import type { Db } from "./db";
import { HttpError } from "./api";
import { buildDayPlan, type DayPlan, type PlanTask } from "./planner";

export type EnsurePlanResult = { plan: DayPlan; rescheduled: number; carried: number };

function toPlanTask(row: typeof planTasks.$inferSelect): PlanTask {
  return {
    id: row.id,
    unitId: row.unitId,
    title: `task ${row.kind}`,
    kind: row.kind as PlanTask["kind"],
    mandatory: row.mandatory,
    assignedDate: String(row.assignedDate),
    scheduledDate: String(row.planDate),
    estimatedMinutes: row.estimatedMinutes,
    priority: row.priority,
    status: row.status as PlanTask["status"],
  };
}

/**
 * Rebuilds today's plan from the ledger and persists the result.
 *
 * The ledger is the record: an unfinished task keeps its original assigned_date
 * forever. Only plan_date moves, and carried_from/overdue_reason explain why, so
 * nothing can be quietly erased to make a day look complete.
 */
export async function ensureDayPlan(
  db: Db,
  userId: string,
  today: string,
  availableMinutes = 180,
): Promise<EnsurePlanResult> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new HttpError(400, "bad_date");

  const rows = await db
    .select()
    .from(planTasks)
    .where(and(eq(planTasks.userId, userId), eq(planTasks.status, "pending")))
    .orderBy(asc(planTasks.assignedDate), asc(planTasks.ordinal));

  const plan = buildDayPlan({ today, tasks: rows.map(toPlanTask), availableMinutes });

  let rescheduled = 0;
  let carried = 0;
  for (const task of plan.tasks) {
    if (String(task.scheduledDate) === today) continue;
    await db
      .update(planTasks)
      .set({ planDate: today, overdueReason: task.reason })
      .where(and(eq(planTasks.id, task.id), eq(planTasks.userId, userId)));
    rescheduled += 1;
  }
  for (const task of plan.deferred) {
    await db
      .update(planTasks)
      .set({
        planDate: task.suggestedDate,
        carriedFrom: task.assignedDate,
        overdueReason: task.reason ?? "carried forward: the day was already full",
      })
      .where(and(eq(planTasks.id, task.id), eq(planTasks.userId, userId)));
    carried += 1;
  }

  return { plan, rescheduled, carried };
}

export async function addTask(
  db: Db,
  userId: string,
  input: {
    date: string;
    kind?: PlanTask["kind"];
    mandatory?: boolean;
    estimatedMinutes?: number;
    priority?: number;
    unitId?: string | null;
    ordinal?: number;
  },
): Promise<typeof planTasks.$inferSelect> {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new HttpError(400, "bad_date");
  const [row] = await db
    .insert(planTasks)
    .values({
      userId,
      planDate: input.date,
      assignedDate: input.date,
      kind: input.kind ?? "study",
      mandatory: input.mandatory ?? true,
      estimatedMinutes: Math.min(600, Math.max(5, input.estimatedMinutes ?? 30)),
      priority: Math.min(100, Math.max(0, input.priority ?? 50)),
      unitId: input.unitId ?? null,
      ordinal: input.ordinal ?? 0,
    })
    .returning();
  return row!;
}

export async function completeTask(db: Db, userId: string, taskId: string): Promise<void> {
  const updated = await db
    .update(planTasks)
    .set({ status: "done", completedAt: new Date() })
    .where(and(eq(planTasks.id, taskId), eq(planTasks.userId, userId)))
    .returning({ id: planTasks.id });
  if (updated.length === 0) throw new HttpError(404, "task_not_found");
}

export async function openTasks(db: Db, userId: string) {
  return db
    .select()
    .from(planTasks)
    .where(and(eq(planTasks.userId, userId), eq(planTasks.status, "pending")))
    .orderBy(asc(planTasks.planDate), asc(planTasks.ordinal));
}
