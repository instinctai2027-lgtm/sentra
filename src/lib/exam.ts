/**
 * Deterministic exam builder and grader.
 *
 * Questions come from the verified question bank; nothing here calls a model.
 * Two rules are enforced in code, not by convention:
 *  - a question that is not verified can never gate an unlock exam;
 *  - a question with zero or more than one correct option is rejected as ambiguous.
 */

export type QuestionKind = "mcq" | "true_false" | "short_answer" | "matching" | "code_reading";

export type Question = {
  id: string;
  unitId: string;
  kind: QuestionKind;
  prompt: string;
  options: { id: string; text: string; correct?: boolean }[];
  answer?: string;
  explanation: string;
  difficulty: number;
  verified: boolean;
  sourcePage?: number | null;
};

export type ExamSplit = { current: number; previous: number; weak: number };

export type BuildExamInput = {
  questions: Question[];
  currentUnitIds: string[];
  previousUnitIds: string[];
  weakUnitIds: string[];
  count: number;
  split?: ExamSplit;
  excludeQuestionIds?: string[];
  seed?: number;
};

export type ExamQuestion = Question & {
  section: "current" | "previous" | "weak";
  shuffledOptions: { id: string; text: string }[];
};

export type Exam = { questions: ExamQuestion[]; split: ExamSplit; rejected: { id: string; reason: string }[] };

const DEFAULT_SPLIT: ExamSplit = { current: 60, previous: 25, weak: 15 };

export function isUsable(question: Question): { ok: boolean; reason?: string } {
  if (!question.verified) return { ok: false, reason: "unverified" };
  if (!question.explanation?.trim()) return { ok: false, reason: "no_explanation" };
  if (question.kind === "mcq") {
    const correct = question.options.filter((option) => option.correct);
    if (question.options.length < 2) return { ok: false, reason: "too_few_options" };
    if (correct.length !== 1) return { ok: false, reason: "ambiguous_key" };
  }
  if (question.kind === "true_false" && question.options.filter((option) => option.correct).length !== 1) {
    return { ok: false, reason: "ambiguous_key" };
  }
  if ((question.kind === "short_answer" || question.kind === "code_reading") && !question.answer?.trim()) {
    return { ok: false, reason: "no_answer" };
  }
  return { ok: true };
}

function shuffle<T>(items: T[], seed: number): T[] {
  const copy = [...items];
  let state = seed || 1;
  for (let i = copy.length - 1; i > 0; i -= 1) {
    state = (state * 1103515245 + 12345) % 2147483648;
    const j = state % (i + 1);
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy;
}

export function buildExam(input: BuildExamInput): Exam {
  const split = input.split ?? DEFAULT_SPLIT;
  const excluded = new Set(input.excludeQuestionIds ?? []);
  const rejected: { id: string; reason: string }[] = [];
  const pool = input.questions.filter((question) => {
    const verdict = isUsable(question);
    if (!verdict.ok) {
      rejected.push({ id: question.id, reason: verdict.reason! });
      return false;
    }
    return !excluded.has(question.id);
  });

  const byUnit = (units: string[]) =>
    pool.filter((question) => units.includes(question.unitId)).sort((a, b) => a.id.localeCompare(b.id));

  const quotas = {
    current: Math.round((input.count * split.current) / 100),
    previous: Math.round((input.count * split.previous) / 100),
    weak: Math.round((input.count * split.weak) / 100),
  };

  const picked: ExamQuestion[] = [];
  const used = new Set<string>();
  const take = (section: keyof typeof quotas, units: string[]) => {
    const candidates = byUnit(units).filter((question) => !used.has(question.id));
    for (const question of candidates.slice(0, quotas[section])) {
      used.add(question.id);
      picked.push({
        ...question,
        section,
        shuffledOptions: shuffle(question.options, (input.seed ?? 7) + picked.length),
      });
    }
  };

  take("current", input.currentUnitIds);
  take("previous", input.previousUnitIds);
  take("weak", input.weakUnitIds);

  for (const question of pool) {
    if (picked.length >= input.count) break;
    if (used.has(question.id)) continue;
    used.add(question.id);
    const section = input.weakUnitIds.includes(question.unitId)
      ? "weak"
      : input.currentUnitIds.includes(question.unitId)
        ? "current"
        : "previous";
    picked.push({ ...question, section, shuffledOptions: shuffle(question.options, (input.seed ?? 7) + picked.length) });
  }

  return { questions: shuffle(picked, input.seed ?? 7), split, rejected };
}

export type Answer = { questionId: string; optionId?: string; text?: string };

export type GradedQuestion = {
  questionId: string;
  correct: boolean;
  expected: string;
  given: string;
  explanation: string;
  unitId: string;
};

export type ExamResult = {
  score: number;
  passed: boolean;
  graded: GradedQuestion[];
  weakUnitIds: string[];
  answered: number;
  total: number;
};

export function gradeExam(exam: Exam, answers: Answer[], passScore = 80): ExamResult {
  const byQuestion = new Map(answers.map((answer) => [answer.questionId, answer]));
  const graded: GradedQuestion[] = exam.questions.map((question) => {
    const answer = byQuestion.get(question.id);
    if (question.kind === "short_answer" || question.kind === "code_reading") {
      const expected = (question.answer ?? "").trim().toLowerCase();
      const given = (answer?.text ?? "").trim().toLowerCase();
      return {
        questionId: question.id,
        correct: Boolean(expected) && expected === given,
        expected: question.answer ?? "",
        given: answer?.text ?? "",
        explanation: question.explanation,
        unitId: question.unitId,
      };
    }
    const correctOption = question.options.find((option) => option.correct);
    return {
      questionId: question.id,
      correct: Boolean(correctOption && answer?.optionId === correctOption.id),
      expected: correctOption?.text ?? "",
      given: question.options.find((option) => option.id === answer?.optionId)?.text ?? "",
      explanation: question.explanation,
      unitId: question.unitId,
    };
  });

  const answered = graded.filter((item) => item.given !== "").length;
  const correct = graded.filter((item) => item.correct).length;
  const score = exam.questions.length === 0 ? 0 : Math.round((correct / exam.questions.length) * 100);
  const weakUnitIds = [...new Set(graded.filter((item) => !item.correct).map((item) => item.unitId))];
  return {
    score,
    passed: score >= passScore && answered === graded.length && graded.length > 0,
    graded,
    weakUnitIds,
    answered,
    total: graded.length,
  };
}

/** Next attempt: new questions where possible, focused on the units just failed. */
export function nextAttempt(input: BuildExamInput, previous: ExamResult): Exam {
  return buildExam({
    ...input,
    weakUnitIds: [...new Set([...input.weakUnitIds, ...previous.weakUnitIds])],
    excludeQuestionIds: [...(input.excludeQuestionIds ?? []), ...previous.graded.map((item) => item.questionId)],
    seed: (input.seed ?? 7) + 1,
  });
}
