import { boolean, date, index, integer, jsonb, numeric, pgTable, primaryKey, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";

export type AgentStatus = {
  sessionId?: string | null;
  /** NORMAL_MODE, STUDY_MODE or EXAM_MODE, as the laptop reports it. */
  mode?: string | null;
  enforcing?: boolean;
  category?: string | null;
  firewall?: { active: boolean; profile: string; ruleCount: number };
  dns?: { active: boolean; port: number; blockedToday: number };
  apps?: { active: boolean; watched: number; blocked: string[] };
  policies?: { browsers: string[]; applied: boolean };
  agentVersion?: string;
  uptimeSeconds?: number;
  lastError?: string | null;
  verifiedAt?: string;
};

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const authSessions = pgTable(
  "auth_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull().unique(),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("auth_sessions_token_idx").on(t.tokenHash)],
);

export const agents = pgTable(
  "agents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    platform: text("platform").notNull().default("windows"),
    tokenHash: text("token_hash").notNull().unique(),
    version: text("version"),
    signingKey: text("signing_key"),
    status: jsonb("status").$type<AgentStatus>(),
    pairedAt: timestamp("paired_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [index("agents_user_idx").on(t.userId)],
);

export const pairingCodes = pgTable("pairing_codes", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  codeHash: text("code_hash").notNull().unique(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const studySessions = pgTable(
  "study_sessions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    agentId: uuid("agent_id").references(() => agents.id, { onDelete: "set null" }),
    category: text("category").notNull(),
    plannedMinutes: integer("planned_minutes").notNull().default(60),
    status: text("status").notNull().default("pending"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    enforcedSeconds: integer("enforced_seconds").notNull().default(0),
    endedReason: text("ended_reason"),
    stats: jsonb("stats").$type<Record<string, unknown>>(),
  },
  (t) => [index("study_sessions_user_started_idx").on(t.userId, t.startedAt)],
);

export const allowlistRules = pgTable(
  "allowlist_rules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    category: text("category").notNull().default("always"),
    pattern: text("pattern").notNull(),
    kind: text("kind").notNull().default("suffix"),
    note: text("note"),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("allowlist_rules_user_id_pattern_key").on(t.userId, t.pattern),
    index("allowlist_user_idx").on(t.userId),
  ],
);

export const appRules = pgTable(
  "app_rules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    category: text("category").notNull().default("always"),
    name: text("name").notNull(),
    match: text("match").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("app_rules_user_id_match_key").on(t.userId, t.match), index("app_rules_user_idx").on(t.userId)],
);

export const settings = pgTable("settings", {
  userId: uuid("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const commands = pgTable(
  "commands",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agents.id, { onDelete: "cascade" }),
    sessionId: uuid("session_id"),
    type: text("type").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    status: text("status").notNull().default("pending"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    result: jsonb("result").$type<Record<string, unknown>>(),
  },
  (t) => [index("commands_agent_status_idx").on(t.agentId, t.status)],
);

export const events = pgTable(
  "events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    agentId: uuid("agent_id"),
    sessionId: uuid("session_id"),
    kind: text("kind").notNull(),
    severity: text("severity").notNull().default("info"),
    message: text("message").notNull(),
    data: jsonb("data").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("events_user_created_idx").on(t.userId, t.createdAt)],
);

export const examAttempts = pgTable(
  "exam_attempts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    sessionId: uuid("session_id").references(() => studySessions.id, { onDelete: "cascade" }),
    score: integer("score").notNull(),
    passed: boolean("passed").notNull().default(false),
    /** "daily" is the unlock quiz; "comprehensive" is the longer, scheduled paper. */
    kind: text("kind").notNull().default("daily"),
    /** What a comprehensive exam covers, frozen when it starts so the result can show it. */
    coverage: jsonb("coverage").$type<{
      subject?: string;
      scope?: "term" | "full_subject";
      throughWeek?: number;
      units?: { unitId: string; title: string; pageStart: number; pageEnd: number }[];
      lessonCount?: number;
    }>(),
    durationMinutes: integer("duration_minutes"),
    passMark: integer("pass_mark"),
    answers: jsonb("answers").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("exam_attempts_session_idx").on(t.sessionId)],
);

export const curriculumDocuments = pgTable(
  "curriculum_documents",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    subject: text("subject").notNull(),
    academicYear: text("academic_year").notNull(),
    edition: text("edition"),
    sourceFilename: text("source_filename").notNull(),
    sourceSha256: text("source_sha256").notNull(),
    pageCount: integer("page_count").notNull().default(0),
    status: text("status").notNull().default("draft"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("curriculum_documents_user_id_source_sha256_key").on(t.userId, t.sourceSha256)],
);

export const curriculumUnits = pgTable(
  "curriculum_units",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    documentId: uuid("document_id")
      .notNull()
      .references(() => curriculumDocuments.id, { onDelete: "cascade" }),
    parentId: uuid("parent_id"),
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    ordinal: integer("ordinal").notNull().default(0),
    pageStart: integer("page_start"),
    pageEnd: integer("page_end"),
    objectives: jsonb("objectives").$type<string[]>().notNull().default([]),
    body: text("body"),
    confidence: numeric("confidence", { precision: 3, scale: 2 }).notNull().default("0.50"),
    needsReview: boolean("needs_review").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("curriculum_units_doc_idx").on(t.documentId, t.ordinal)],
);

export const planTasks = pgTable(
  "plan_tasks",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    planDate: date("plan_date").notNull(),
    assignedDate: date("assigned_date").notNull(),
    unitId: uuid("unit_id"),
    kind: text("kind").notNull().default("study"),
    mandatory: boolean("mandatory").notNull().default(true),
    priority: integer("priority").notNull().default(50),
    estimatedMinutes: integer("estimated_minutes").notNull().default(30),
    status: text("status").notNull().default("pending"),
    carriedFrom: date("carried_from"),
    overdueReason: text("overdue_reason"),
    ordinal: integer("ordinal").notNull().default(0),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("plan_tasks_user_date_idx").on(t.userId, t.planDate)],
);

export const questions = pgTable(
  "questions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    unitId: uuid("unit_id"),
    kind: text("kind").notNull(),
    prompt: text("prompt").notNull(),
    options: jsonb("options").$type<{ id: string; text: string; correct?: boolean }[]>().notNull().default([]),
    answer: jsonb("answer").$type<string | null>(),
    explanation: text("explanation"),
    difficulty: integer("difficulty").notNull().default(2),
    sourcePage: integer("source_page"),
    origin: text("origin").notNull().default("template"),
    verified: boolean("verified").notNull().default(false),
    /**
     * True for anything lifted from the ministry assessment book: kept to judge
     * coverage, difficulty and style, never served in a quiz or a comprehensive paper.
     */
    referenceOnly: boolean("reference_only").notNull().default(false),
    /** A question he flagged as bad or ambiguous is excluded from future papers. */
    flagged: boolean("flagged").notNull().default(false),
    flagReason: text("flag_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("questions_user_unit_idx").on(t.userId, t.unitId)],
);

export const questionResponses = pgTable("question_responses", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  attemptId: uuid("attempt_id")
    .notNull()
    .references(() => examAttempts.id, { onDelete: "cascade" }),
  questionId: uuid("question_id")
    .notNull()
    .references(() => questions.id, { onDelete: "cascade" }),
  answer: jsonb("answer").$type<Record<string, unknown>>(),
  correct: boolean("correct").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const mastery = pgTable(
  "mastery",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    unitId: uuid("unit_id").notNull(),
    score: integer("score").notNull().default(0),
    attempts: integer("attempts").notNull().default(0),
    correct: integer("correct").notNull().default(0),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    nextReviewAt: timestamp("next_review_at", { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.userId, t.unitId] })],
);

/**
 * A file the student sent from the phone or added from the laptop. It stays
 * quarantined until the content check approves it; a rejected file is never
 * served, and a pending one waits rather than being let through.
 */
export const studyFiles = pgTable("study_files", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  filename: text("filename").notNull(),
  mimeType: text("mime_type").notNull().default("application/octet-stream"),
  byteSize: integer("byte_size").notNull().default(0),
  sha256: text("sha256").notNull(),
  source: text("source").notNull().default("phone"),
  status: text("status").notNull().default("pending"),
  reasonAr: text("reason_ar"),
  reasonEn: text("reason_en"),
  kind: text("kind"),
  excerpt: text("excerpt"),
  storagePath: text("storage_path").notNull(),
  reviewedBy: text("reviewed_by"),
  reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * The official course map (خريطة الكورسات). It owns the order and the exam scope;
 * the books own the content. Without an official map the app falls back to book
 * order and labels it provisional.
 */
export const courseMaps = pgTable("course_maps", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  subject: text("subject").notNull(),
  academicYear: text("academic_year").notNull(),
  source: text("source").notNull().default("provisional"),
  filename: text("filename"),
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const courseMapEntries = pgTable("course_map_entries", {
  id: uuid("id").primaryKey().defaultRandom(),
  mapId: uuid("map_id")
    .notNull()
    .references(() => courseMaps.id, { onDelete: "cascade" }),
  orderIndex: integer("order_index").notNull(),
  unitTitle: text("unit_title").notNull(),
  lessonTitle: text("lesson_title"),
  documentId: uuid("document_id"),
  unitId: uuid("unit_id"),
  examScope: boolean("exam_scope").notNull().default(true),
  examWeight: integer("exam_weight").notNull().default(1),
  notes: text("notes"),
});

export const schema = {
  users,
  authSessions,
  agents,
  pairingCodes,
  studySessions,
  allowlistRules,
  appRules,
  settings,
  commands,
  events,
  examAttempts,
  curriculumDocuments,
  curriculumUnits,
  planTasks,
  questions,
  questionResponses,
  mastery,
  studyFiles,
  courseMaps,
  courseMapEntries,
};
