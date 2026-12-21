import { beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { applyDdl, type Db } from "@/lib/db";
import { addTask, completeTask, ensureDayPlan, openTasks } from "@/lib/plans";

let db: Db;
let userId: string;
const today = "2026-12-21";

beforeEach(async () => {
  const client = new PGlite();
  db = drizzle(client, { schema }) as unknown as Db;
  await applyDdl(db);
  const [user] = await db.insert(schema.users).values({ email: "p@q.co", passwordHash: "x" }).returning();
  userId = user!.id;
});

describe("plan persistence", () => {
  it("keeps an unfinished task in the ledger with its original date", async () => {
    const overdue = await addTask(db, userId, { date: "2026-12-18", estimatedMinutes: 90 });
    const result = await ensureDayPlan(db, userId, today, 60);
    expect(result.plan.overloaded).toBe(true);
    const rows = await openTasks(db, userId);
    expect(rows).toHaveLength(1);
    expect(String(rows[0]!.assignedDate)).toBe("2026-12-18");
    expect(String(rows[0]!.planDate)).toBe("2026-12-22");
    expect(String(rows[0]!.carriedFrom)).toBe("2026-12-18");
    expect(rows[0]!.overdueReason).toContain("overdue");
    expect(rows[0]!.id).toBe(overdue.id);
  });

  it("puts overdue work first and never drops a task", async () => {
    await addTask(db, userId, { date: today, estimatedMinutes: 30, priority: 90 });
    await addTask(db, userId, { date: "2026-12-17", estimatedMinutes: 30 });
    await addTask(db, userId, { date: "2026-12-20", estimatedMinutes: 30, kind: "exam" });
    const result = await ensureDayPlan(db, userId, today, 60);
    expect(result.plan.tasks).toHaveLength(2);
    expect(result.plan.tasks[0]!.assignedDate).toBe("2026-12-17");
    expect(result.carried).toBe(1);
    expect(await openTasks(db, userId)).toHaveLength(3);
  });

  it("removes a completed task from the next plan", async () => {
    const task = await addTask(db, userId, { date: today, estimatedMinutes: 30 });
    await completeTask(db, userId, task.id);
    const result = await ensureDayPlan(db, userId, today, 120);
    expect(result.plan.tasks).toHaveLength(0);
    const [row] = await db.select().from(schema.planTasks).where(eq(schema.planTasks.id, task.id));
    expect(row!.status).toBe("done");
    expect(row!.completedAt).not.toBeNull();
  });

  it("rejects a malformed date and an unknown task", async () => {
    await expect(ensureDayPlan(db, userId, "21-12-2026")).rejects.toThrow();
    await expect(completeTask(db, userId, "00000000-0000-0000-0000-000000000000")).rejects.toThrow();
  });
});
