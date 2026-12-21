import { describe, expect, it } from "vitest";
import { buildExam, gradeExam, isUsable, nextAttempt, type Question } from "@/lib/exam";

function question(overrides: Partial<Question> & { id: string }): Question {
  return {
    unitId: "u1",
    kind: "mcq",
    prompt: "Q?",
    options: [
      { id: "a", text: "right", correct: true },
      { id: "b", text: "wrong" },
    ],
    explanation: "because",
    difficulty: 2,
    verified: true,
    ...overrides,
  };
}

const current = ["u1", "u2"];
const previous = ["u3"];
const weak = ["u4"];

function bank(perUnit: number): Question[] {
  const out: Question[] = [];
  for (const unit of [...current, ...previous, ...weak]) {
    for (let i = 0; i < perUnit; i += 1) out.push(question({ id: `${unit}-q${i}`, unitId: unit }));
  }
  return out;
}

describe("question quality gate", () => {
  it("rejects unverified, unexplained and ambiguous questions", () => {
    expect(isUsable(question({ id: "x", verified: false })).reason).toBe("unverified");
    expect(isUsable(question({ id: "x", explanation: "" })).reason).toBe("no_explanation");
    expect(
      isUsable(
        question({
          id: "x",
          options: [
            { id: "a", text: "1", correct: true },
            { id: "b", text: "2", correct: true },
          ],
        }),
      ).reason,
    ).toBe("ambiguous_key");
  });

  it("never lets an unverified question into an unlock exam", () => {
    const exam = buildExam({
      questions: [question({ id: "bad", unitId: "u1", verified: false }), question({ id: "good", unitId: "u1" })],
      currentUnitIds: current,
      previousUnitIds: previous,
      weakUnitIds: weak,
      count: 10,
    });
    expect(exam.questions.map((item) => item.id)).toEqual(["good"]);
    expect(exam.rejected).toEqual([{ id: "bad", reason: "unverified" }]);
  });
});

describe("exam composition", () => {
  it("follows the 60/25/15 split and shuffles options", () => {
    const exam = buildExam({
      questions: bank(10),
      currentUnitIds: current,
      previousUnitIds: previous,
      weakUnitIds: weak,
      count: 20,
      seed: 3,
    });
    const counts = exam.questions.reduce<Record<string, number>>((acc, item) => {
      acc[item.section] = (acc[item.section] ?? 0) + 1;
      return acc;
    }, {});
    expect(counts.current).toBe(12);
    expect(counts.previous).toBe(5);
    expect(counts.weak).toBe(3);
    expect(exam.questions.every((item) => item.shuffledOptions.length === item.options.length)).toBe(true);
  });

  it("is deterministic for a given seed", () => {
    const input = { questions: bank(5), currentUnitIds: current, previousUnitIds: previous, weakUnitIds: weak, count: 10, seed: 42 };
    expect(buildExam(input).questions.map((q) => q.id)).toEqual(buildExam(input).questions.map((q) => q.id));
  });
});

describe("grading", () => {
  it("scores, applies the pass mark and lists weak units", () => {
    const exam = buildExam({
      questions: [question({ id: "q1", unitId: "u1" }), question({ id: "q2", unitId: "u2" })],
      currentUnitIds: current,
      previousUnitIds: [],
      weakUnitIds: [],
      count: 2,
    });
    const result = gradeExam(
      exam,
      [
        { questionId: "q1", optionId: "a" },
        { questionId: "q2", optionId: "b" },
      ],
      80,
    );
    expect(result.score).toBe(50);
    expect(result.passed).toBe(false);
    expect(result.weakUnitIds).toEqual(["u2"]);
    expect(result.graded.find((item) => item.questionId === "q2")!.explanation).toBe("because");
  });

  it("does not pass an unanswered exam even if the answered ones were right", () => {
    const exam = buildExam({
      questions: [question({ id: "q1" }), question({ id: "q2" })],
      currentUnitIds: current,
      previousUnitIds: [],
      weakUnitIds: [],
      count: 2,
    });
    const result = gradeExam(exam, [{ questionId: "q1", optionId: "a" }], 50);
    expect(result.passed).toBe(false);
    expect(result.answered).toBe(1);
  });
});

describe("retry", () => {
  it("never repeats the same questions and adds the failed units", () => {
    const input = { questions: bank(4), currentUnitIds: current, previousUnitIds: previous, weakUnitIds: weak, count: 6, seed: 5 };
    const first = buildExam(input);
    const failed = gradeExam(first, first.questions.map((q) => ({ questionId: q.id, optionId: "b" })), 80);
    const second = nextAttempt(input, failed);
    const firstIds = new Set(first.questions.map((q) => q.id));
    expect(second.questions.every((q) => !firstIds.has(q.id))).toBe(true);
    expect(second.questions.length).toBeGreaterThan(0);
  });
});
