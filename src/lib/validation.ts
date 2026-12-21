import { HttpError } from "./api";

/**
 * His actual structure. Four school subjects carry the curriculum, the weekly pace,
 * the exams, mastery and the report. German and Cisco are course tracks: they can
 * hold their own material and progress, they show in the planner as optional, and
 * they never gate the daily unlock or appear in a school paper. "always" is for
 * general infrastructure (fonts, Cloudflare, a media CDN) that is on in any session.
 */
export const SUBJECTS = ["arabic", "english", "history", "programming"] as const;
export const COURSE_TRACKS = ["german", "cisco"] as const;
export const CATEGORIES = [...SUBJECTS, ...COURSE_TRACKS, "always"] as const;
export type Subject = (typeof SUBJECTS)[number];
export type CourseTrack = (typeof COURSE_TRACKS)[number];
export type Category = (typeof CATEGORIES)[number];

/** Categories that are always available, whatever session category is selected. */
export const ALWAYS_ON_CATEGORIES: Category[] = ["always"];

export function isSubject(value: string): value is Subject {
  return (SUBJECTS as readonly string[]).includes(value);
}

export function isCourseTrack(value: string): value is CourseTrack {
  return (COURSE_TRACKS as readonly string[]).includes(value);
}

export const DOMAIN_KINDS = ["exact", "suffix", "ip"] as const;
export type DomainKind = (typeof DOMAIN_KINDS)[number];

const IPV4_RE = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const LABEL_RE = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
// Patterns that would allowlist the whole internet or a public suffix.
const FORBIDDEN_SUFFIXES = new Set([
  "com", "net", "org", "io", "co", "edu", "gov", "info", "biz", "dev", "app",
  "me", "tv", "xyz", "online", "site", "eg", "uk", "de", "us", "ru", "cn",
]);

const SECOND_LEVEL = new Set(["co", "com", "net", "org", "gov", "edu", "ac", "or", "ne", "go", "nic"]);

export type NormalizedDomain = { pattern: string; kind: DomainKind };

/**
 * Accepts "example.com", "*.example.com", "https://Example.com/path?q=1" or an IPv4
 * literal. Returns a canonical allowlist entry. Bare domains are exact-match;
 * a leading "*." makes the entry cover the domain and all of its subdomains.
 */
export function normalizeDomain(input: unknown): NormalizedDomain {
  if (typeof input !== "string") throw new HttpError(400, "domain_must_be_string");
  let raw = input.trim().toLowerCase();
  if (!raw) throw new HttpError(400, "domain_empty");
  if (raw.length > 253) throw new HttpError(400, "domain_too_long");
  if (/[\s"'`<>/\\]/.test(raw.replace(/^https?:\/\//, "").split("/")[0] ?? "")) {
    throw new HttpError(400, "domain_has_invalid_characters");
  }

  if (/^https?:\/\//.test(raw)) {
    try {
      raw = new URL(raw).hostname;
    } catch {
      throw new HttpError(400, "domain_invalid_url");
    }
  }
  // Strip path, query, port and a trailing dot.
  raw = raw.split("/")[0]!.split("?")[0]!.split("#")[0]!;
  raw = raw.replace(/:\d+$/, "").replace(/\.$/, "");
  if (!raw) throw new HttpError(400, "domain_empty");

  if (IPV4_RE.test(raw)) return { pattern: raw, kind: "ip" };
  if (/[:\[\]]/.test(raw)) throw new HttpError(400, "ipv6_not_supported");

  let kind: DomainKind = "exact";
  if (raw.startsWith("*.")) {
    kind = "suffix";
    raw = raw.slice(2);
  }
  if (raw.includes("*")) throw new HttpError(400, "wildcard_only_as_leading_label");

  const labels = raw.split(".");
  if (labels.length < 2) throw new HttpError(400, "domain_needs_a_dot");
  if (!labels.every((label) => LABEL_RE.test(label))) throw new HttpError(400, "domain_label_invalid");
  if (
    kind === "suffix" &&
    labels.length === 2 &&
    FORBIDDEN_SUFFIXES.has(labels[1]!) &&
    SECOND_LEVEL.has(labels[0]!)
  ) {
    throw new HttpError(400, "refusing_to_allowlist_a_public_suffix");
  }
  if (labels.length > 8) throw new HttpError(400, "domain_too_many_labels");
  return { pattern: raw, kind };
}

const EXE_RE = /^[a-z0-9._-]+\.exe$/;

/**
 * Application allowlist entries are executable names ("code.exe") or absolute
 * Windows paths with an optional single "*" glob ("C:\\Tools\\bin\\*.exe").
 */
export function normalizeAppMatch(input: unknown): string {
  if (typeof input !== "string") throw new HttpError(400, "app_match_must_be_string");
  const raw = input.trim();
  if (!raw) throw new HttpError(400, "app_match_empty");
  if (raw.length > 260) throw new HttpError(400, "app_match_too_long");
  if (raw.includes("..")) throw new HttpError(400, "app_match_path_traversal");
  if (/[<>"|?]/.test(raw)) throw new HttpError(400, "app_match_invalid_characters");
  const lower = raw.toLowerCase();

  if (lower.includes("\\") || lower.includes("/")) {
    if (!/^[a-z]:\\/.test(lower)) throw new HttpError(400, "app_match_must_be_absolute_path");
    if (!/\.exe$/.test(lower) && !/\*\.exe$/.test(lower)) {
      throw new HttpError(400, "app_match_must_target_an_exe");
    }
    return lower;
  }
  if (lower.includes("*")) throw new HttpError(400, "app_match_glob_needs_a_path");
  if (!EXE_RE.test(lower)) throw new HttpError(400, "app_match_must_be_exe_name");
  return lower;
}

export function parseCategory(input: unknown, fallback: Category = "programming"): Category {
  if (input === undefined || input === null || input === "") return fallback;
  if (typeof input !== "string" || !(CATEGORIES as readonly string[]).includes(input)) {
    throw new HttpError(400, "invalid_category");
  }
  return input as Category;
}

export function parseIntInRange(input: unknown, min: number, max: number, field: string): number {
  const value = typeof input === "string" ? Number(input) : input;
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) {
    throw new HttpError(400, `${field}_must_be_integer`);
  }
  if (value < min || value > max) throw new HttpError(400, `${field}_out_of_range`);
  return value;
}

export function parseString(input: unknown, field: string, maxLength: number): string {
  if (typeof input !== "string") throw new HttpError(400, `${field}_must_be_string`);
  const trimmed = input.trim();
  if (!trimmed) throw new HttpError(400, `${field}_empty`);
  if (trimmed.length > maxLength) throw new HttpError(400, `${field}_too_long`);
  return trimmed;
}

export function parseBoolean(input: unknown, fallback = false): boolean {
  return typeof input === "boolean" ? input : fallback;
}

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
