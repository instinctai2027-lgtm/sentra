/**
 * The school years a student can sign up for, and the one follow-up question each year
 * asks.
 *
 * Everything about the choices lives here: the signup form, the settings screen and the
 * API all read this list, so adding a year later means adding one object, and adding a
 * follow-up list to an existing year means filling in `followUp`. Nothing about the
 * options is written in a form.
 *
 * A year without `followUp` simply does not ask the second question — the field is
 * hidden rather than filled with invented choices.
 */

export type FollowUpOption = {
  id: string;
  ar: string;
  en: string;
};

export type FollowUp = {
  /** What is stored on the account: `track` covers a شعبة, a مسار and a second language. */
  key: "track";
  ar: string;
  en: string;
  options: FollowUpOption[];
};

export type GradeOption = {
  id: string;
  ar: string;
  en: string;
  followUp?: FollowUp;
};

const BACCALAUREATE_TRACKS: FollowUp = {
  key: "track",
  ar: "المسار",
  en: "Track",
  options: [
    { id: "health-sciences", ar: "طب وعلوم الحياة", en: "Medicine and life sciences" },
    { id: "engineering-cs", ar: "هندسة وعلوم الحاسب", en: "Engineering and computer science" },
    { id: "business", ar: "أعمال", en: "Business" },
    { id: "arts", ar: "آداب وفنون", en: "Arts and humanities" },
  ],
};

const GENERAL_SECONDARY_TRACKS: FollowUp = {
  key: "track",
  ar: "الشعبة",
  en: "Section",
  options: [
    { id: "scientific", ar: "علمي", en: "Scientific" },
    { id: "literary", ar: "أدبي", en: "Literary" },
  ],
};

export const GRADES: GradeOption[] = [
  {
    id: "grade2-general",
    ar: "تانية ثانوي عام",
    en: "Second secondary, general",
    followUp: GENERAL_SECONDARY_TRACKS,
  },
  {
    id: "grade2-baccalaureate",
    ar: "تانية بكالوريا",
    en: "Second secondary, Baccalaureate",
    followUp: BACCALAUREATE_TRACKS,
  },
];

/** The year the platform was built for, and the one an existing account is given. */
export const DEFAULT_GRADE = "grade2-baccalaureate";

export function findGrade(value: unknown): GradeOption | undefined {
  return typeof value === "string" ? GRADES.find((grade) => grade.id === value) : undefined;
}

export function isGrade(value: unknown): value is string {
  return Boolean(findGrade(value));
}

/** The follow-up answer must belong to the chosen year's own list. */
export function isValidTrack(gradeId: unknown, trackId: unknown): boolean {
  const grade = findGrade(gradeId);
  if (!grade) return false;
  if (!grade.followUp) return true; // nothing to answer for this year
  return typeof trackId === "string" && grade.followUp.options.some((option) => option.id === trackId);
}

export function gradeLabel(id: string | null | undefined, lang: "ar" | "en"): string {
  const found = findGrade(id);
  if (!found) return "—";
  return lang === "ar" ? found.ar : found.en;
}

export function trackLabel(
  gradeId: string | null | undefined,
  trackId: string | null | undefined,
  lang: "ar" | "en",
): string {
  const found = findGrade(gradeId);
  const option = found?.followUp?.options.find((item) => item.id === trackId);
  if (!option) return "—";
  return lang === "ar" ? option.ar : option.en;
}

/** What the forms receive: the whole tree, with both labels. */
export function gradeChoices(): GradeOption[] {
  return GRADES.map((grade) => ({ ...grade }));
}
