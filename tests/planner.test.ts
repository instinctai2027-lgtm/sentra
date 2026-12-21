import { describe, expect, it } from "vitest";
import { buildDayPlan, computeDebt, unlockEligibility, type PlanTask } from "@/lib/planner";

let counter = 0;
function task(overrides: Partial<PlanTask>): PlanTask {
  counter += 1;
  return {
    id: `t${counter}`,
    unitId: null,
    title: "lesson",
    kind: "study",
    mandatory: true,
    assignedDate: "2026-12-21",
    scheduledDate: "2026-12-21",
    estimatedMinutes: 30,
    priority: 50,
    status: "pending",
    ...overrides,
  };
}

const today = "2026-12-21";

describe("debt ledger", () => {
  it("counts overdue work and never hides it", () => {
    const tasks = [
      task({ assignedDate: "2026-12-18", estimatedMinutes: 40 }),
      task({ assignedDate: "2026-12-20", kind: "exam", estimatedMinutes: 20 }),
      task({ assignedDate: today, estimatedMinutes: 30 }),
      task({ assignedDate: "2026-12-19", status: "done" }),
    ];
    const debt = computeDebt(tasks, today);
    expect(debt.tasks).toBe(2);
    expect(debt.minutes).toBe(60);
    expect(debt.overdueMandatory).toBe(1);
    expect(debt.overdueExams).toBe(1);
  });
});

describe("day plan", () => {
  it("puts overdue mandatory lessons first, then overdue exams, then today", () => {
    const plan = buildDayPlan({
      today,
      availableMinutes: 240,
      tasks: [
        task({ title: "today", assignedDate: today }),
        task({ title: "exam", kind: "exam", assignedDate: "2026-12-19" }),
        task({ title: "overdue", assignedDate: "2026-12-17" }),
      ],
    });
    expect(plan.tasks.map((item) => item.title)).toEqual(["overdue", "exam", "today"]);
    expect(plan.tasks[0]!.overdueDays).toBe(4);
  });

  it("respects the daily cap and spreads the rest without dropping anything", () => {
    const tasks = Array.from({ length: 6 }, (_, index) =>
      task({ title: `t${index}`, estimatedMinutes: 60, assignedDate: `2026-12-${16 + index}` }),
    );
    const plan = buildDayPlan({ today, availableMinutes: 180, tasks, perDayCapacityMinutes: 120 });
    expect(plan.totalMinutes).toBeLessThanOrEqual(180);
    expect(plan.overloaded).toBe(true);
    expect(plan.tasks.length + plan.deferred.length).toBe(tasks.length);
    expect(plan.deferred.every((item) => item.suggestedDate > today)).toBe(true);
    expect(plan.deferred.every((item) => item.assignedDate <= today)).toBe(true);
  });

  it("does not overload a light day", () => {
    const plan = buildDayPlan({ today, availableMinutes: 120, tasks: [task({ estimatedMinutes: 45 })] });
    expect(plan.overloaded).toBe(false);
    expect(plan.recoveryDays).toBe(0);
    expect(plan.deferred).toHaveLength(0);
  });

  it("is deterministic", () => {
    const tasks = [task({ title: "a" }), task({ title: "b", assignedDate: "2026-12-19" })];
    const first = buildDayPlan({ today, availableMinutes: 120, tasks });
    const second = buildDayPlan({ today, availableMinutes: 120, tasks });
    expect(first.tasks.map((t) => t.title)).toEqual(second.tasks.map((t) => t.title));
  });
});

describe("unlock eligibility", () => {
  it("blocks while any overdue mandatory task remains", () => {
    const plan = buildDayPlan({
      today,
      availableMinutes: 60,
      tasks: [task({ estimatedMinutes: 90, assignedDate: "2026-12-18" })],
    });
    const state = unlockEligibility(plan, { examPassed: true, requiredRevisionDone: true, today });
    expect(state.eligible).toBe(false);
    expect(state.missing.join(" ")).toContain("overdue");
  });

  it("unlocks only when tasks, exam and revision are all done", () => {
    const plan = buildDayPlan({
      today,
      availableMinutes: 120,
      tasks: [task({ estimatedMinutes: 30, status: "done" })],
    });
    expect(unlockEligibility(plan, { examPassed: false, requiredRevisionDone: true, today }).eligible).toBe(false);
    expect(unlockEligibility(plan, { examPassed: true, requiredRevisionDone: false, today }).eligible).toBe(false);
    expect(unlockEligibility(plan, { examPassed: true, requiredRevisionDone: true, today }).eligible).toBe(true);
  });
});
