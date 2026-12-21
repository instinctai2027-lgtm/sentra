/**
 * Weekly pacing: the school moves at about one lesson per subject per week, so the
 * roadmap is built in weeks and the daily plan is slices of that week's lesson.
 * Debt carries in weeks, never as a pile of lessons on one day.
 */

export type PaceUnit = {
  id: string;
  subject: string;
  title: string;
  ordinal: number;
  pageStart: number;
  pageEnd: number;
};

export type WeekSlot = {
  week: number;
  weekStart: string;
  subject: string;
  unitId: string;
  title: string;
  pageStart: number;
  pageEnd: number;
  /** True when this lesson is being repeated because an earlier week slipped. */
  carriedFrom: number | null;
};

export type Roadmap = {
  slots: WeekSlot[];
  /** Weeks needed per subject at the configured pace. */
  weeksBySubject: Record<string, number>;
  /** Projected finish date per subject, from the roadmap's start. */
  finishBySubject: Record<string, string>;
  paceBySubject: Record<string, number>;
};

export const DEFAULT_PACE = 1;

/** Adds whole weeks to an ISO date (YYYY-MM-DD) without touching the clock. */
export function addWeeks(isoDate: string, weeks: number): string {
  const [year, month, day] = isoDate.split("-").map(Number);
  const base = new Date(Date.UTC(year!, (month ?? 1) - 1, day ?? 1));
  base.setUTCDate(base.getUTCDate() + weeks * 7);
  return base.toISOString().slice(0, 10);
}

export function weeksBetween(startIso: string, endIso: string): number {
  const start = Date.parse(`${startIso}T00:00:00Z`);
  const end = Date.parse(`${endIso}T00:00:00Z`);
  if (Number.isNaN(start) || Number.isNaN(end)) return 0;
  // Weeks elapsed: a date before the start is zero weeks, never a negative one.
  return Math.max(0, Math.floor((end - start) / (7 * 24 * 3600 * 1000)));
}

/**
 * Builds the weekly roadmap. Each subject gets at most `pace` lessons per week;
 * a lesson that was not finished in its week moves to the next week instead of
 * being dropped or doubled up.
 */
export function buildRoadmap(input: {
  units: PaceUnit[];
  startDate: string;
  weeks: number;
  paceBySubject?: Record<string, number>;
  completedUnitIds?: string[];
}): Roadmap {
  const paceBySubject: Record<string, number> = {};
  const bySubject = new Map<string, PaceUnit[]>();
  for (const unit of input.units) {
    const list = bySubject.get(unit.subject) ?? [];
    list.push(unit);
    bySubject.set(unit.subject, list);
  }
  const completed = new Set(input.completedUnitIds ?? []);
  const slots: WeekSlot[] = [];
  const weeksBySubject: Record<string, number> = {};
  const finishBySubject: Record<string, string> = {};

  for (const [subject, units] of bySubject) {
    const pace = Math.max(1, Math.min(7, input.paceBySubject?.[subject] ?? DEFAULT_PACE));
    paceBySubject[subject] = pace;
    const ordered = [...units].sort((a, b) => a.ordinal - b.ordinal);
    let cursor = 0;
    let lastWeek = 0;
    for (let week = 0; week < input.weeks; week += 1) {
      const weekStart = addWeeks(input.startDate, week);
      for (let slot = 0; slot < pace; slot += 1) {
        // Finished lessons are skipped entirely: they never occupy a later week.
        while (ordered[cursor] && completed.has(ordered[cursor]!.id)) cursor += 1;
        const unit = ordered[cursor];
        if (!unit) break;
        const isCarry = completed.has(unit.id) ? false : slots.some(
          (existing) => existing.subject === subject && existing.unitId === unit.id,
        );
        slots.push({
          week,
          weekStart,
          subject,
          unitId: unit.id,
          title: unit.title,
          pageStart: unit.pageStart,
          pageEnd: unit.pageEnd,
          carriedFrom: isCarry ? Math.max(0, week - 1) : null,
        });
        lastWeek = week;
        if (!isCarry) cursor += 1;
      }
      if (cursor >= ordered.length) break;
    }
    weeksBySubject[subject] = lastWeek + 1;
    finishBySubject[subject] = addWeeks(input.startDate, lastWeek);
  }

  return { slots, weeksBySubject, finishBySubject, paceBySubject };
}

/** The slice of this week's lesson that belongs to a given day. */
export function daySlice(slot: WeekSlot, dayIndex: number, daysPerWeek = 6): { from: number; to: number } {
  const span = Math.max(1, slot.pageEnd - slot.pageStart + 1);
  const perDay = Math.max(1, Math.ceil(span / daysPerWeek));
  const from = slot.pageStart + dayIndex * perDay;
  const to = Math.min(slot.pageEnd, from + perDay - 1);
  return { from: Math.min(from, slot.pageEnd), to };
}

/** Coverage of a comprehensive exam: everything scheduled up to the exam's week. */
export function coverageThroughWeek(roadmap: Roadmap, throughWeek: number): WeekSlot[] {
  return roadmap.slots.filter((slot) => slot.week <= throughWeek);
}
