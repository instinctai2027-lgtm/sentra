import { describe, expect, it } from "vitest";
import { addWeeks, buildRoadmap, coverageThroughWeek, daySlice, weeksBetween } from "@/lib/pacing";

const units = [
  { id: "h1", subject: "History", title: "Unit 1 lesson 1", ordinal: 1, pageStart: 9, pageEnd: 20 },
  { id: "h2", subject: "History", title: "Unit 1 lesson 2", ordinal: 2, pageStart: 21, pageEnd: 30 },
  { id: "h3", subject: "History", title: "Unit 1 lesson 3", ordinal: 3, pageStart: 31, pageEnd: 40 },
  { id: "a1", subject: "Arabic", title: "الدرس الأول", ordinal: 1, pageStart: 8, pageEnd: 25 },
];

describe("weekly pacing", () => {
  it("puts one lesson per subject per week at the default pace", () => {
    const roadmap = buildRoadmap({ units, startDate: "2026-09-06", weeks: 12 });
    const week0 = roadmap.slots.filter((slot) => slot.week === 0);
    expect(week0).toHaveLength(2);
    expect(week0.map((slot) => slot.subject).sort()).toEqual(["Arabic", "History"]);
    const week1 = roadmap.slots.filter((slot) => slot.week === 1 && slot.subject === "History");
    expect(week1[0]?.unitId).toBe("h2");
  });

  it("finishes History after three weeks and reports the projected finish date", () => {
    const roadmap = buildRoadmap({ units, startDate: "2026-09-06", weeks: 12 });
    expect(roadmap.weeksBySubject.History).toBe(3);
    expect(roadmap.finishBySubject.History).toBe(addWeeks("2026-09-06", 2));
    expect(roadmap.finishBySubject.Arabic).toBe("2026-09-06");
  });

  it("honours a faster pace for one subject", () => {
    const roadmap = buildRoadmap({
      units, startDate: "2026-09-06", weeks: 12, paceBySubject: { History: 2 },
    });
    expect(roadmap.weeksBySubject.History).toBe(2);
    expect(roadmap.slots.filter((slot) => slot.subject === "History" && slot.week === 0)).toHaveLength(2);
  });

  it("carries a missed week forward instead of piling lessons onto one day", () => {
    const roadmap = buildRoadmap({
      units, startDate: "2026-09-06", weeks: 12, completedUnitIds: ["h1"],
    });
    const historyWeeks = roadmap.slots.filter((slot) => slot.subject === "History").map((slot) => slot.unitId);
    expect(historyWeeks[0]).toBe("h2");
    expect(new Set(historyWeeks).size).toBe(historyWeeks.length);
  });

  it("slices a week's lesson across the days of that week", () => {
    const roadmap = buildRoadmap({ units, startDate: "2026-09-06", weeks: 4 });
    const first = roadmap.slots.find((slot) => slot.unitId === "h1")!;
    const monday = daySlice(first, 0);
    const saturday = daySlice(first, 5);
    expect(monday.from).toBe(9);
    expect(monday.to).toBeLessThan(saturday.to);
    expect(saturday.to).toBe(20);
  });

  it("covers exactly the weeks elapsed for a comprehensive exam", () => {
    const roadmap = buildRoadmap({ units, startDate: "2026-09-06", weeks: 12 });
    const through1 = coverageThroughWeek(roadmap, 1);
    expect(through1.filter((slot) => slot.subject === "History")).toHaveLength(2);
    expect(through1.filter((slot) => slot.subject === "History").map((slot) => slot.unitId)).toEqual(["h1", "h2"]);
  });

  it("counts weeks between dates", () => {
    expect(weeksBetween("2026-09-06", "2026-09-20")).toBe(2);
    expect(weeksBetween("2026-09-06", "2026-09-05")).toBe(0);
  });
});
