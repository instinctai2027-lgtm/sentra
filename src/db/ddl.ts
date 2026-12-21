/**
 * Authoritative, idempotent DDL. Applied once per cold start (see lib/db.ts).
 * Keep in sync with src/db/schema.ts - tests/schema.test.ts compares the applied
 * database against the Drizzle definitions so drift fails CI.
 */
export const DDL_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email text NOT NULL UNIQUE,
    password_hash text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS auth_sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash text NOT NULL UNIQUE,
    user_agent text,
    created_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS agents (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name text NOT NULL,
    platform text NOT NULL DEFAULT 'windows',
    token_hash text NOT NULL UNIQUE,
    version text,
    status jsonb,
    paired_at timestamptz NOT NULL DEFAULT now(),
    last_seen_at timestamptz,
    revoked_at timestamptz
  )`,
  `CREATE TABLE IF NOT EXISTS pairing_codes (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    code_hash text NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL,
    used_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS study_sessions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    agent_id uuid REFERENCES agents(id) ON DELETE SET NULL,
    category text NOT NULL,
    planned_minutes integer NOT NULL DEFAULT 60,
    status text NOT NULL DEFAULT 'pending',
    started_at timestamptz NOT NULL DEFAULT now(),
    ended_at timestamptz,
    enforced_seconds integer NOT NULL DEFAULT 0,
    ended_reason text,
    stats jsonb
  )`,
  `CREATE TABLE IF NOT EXISTS allowlist_rules (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category text NOT NULL DEFAULT 'custom',
    pattern text NOT NULL,
    kind text NOT NULL DEFAULT 'suffix',
    note text,
    enabled boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, pattern)
  )`,
  `CREATE TABLE IF NOT EXISTS app_rules (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    category text NOT NULL DEFAULT 'custom',
    name text NOT NULL,
    match text NOT NULL,
    enabled boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, match)
  )`,
  `CREATE TABLE IF NOT EXISTS settings (
    user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    data jsonb NOT NULL DEFAULT '{}'::jsonb,
    updated_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE IF NOT EXISTS commands (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    session_id uuid,
    type text NOT NULL,
    payload jsonb NOT NULL DEFAULT '{}'::jsonb,
    status text NOT NULL DEFAULT 'pending',
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz,
    delivered_at timestamptz,
    completed_at timestamptz,
    result jsonb
  )`,
  `CREATE TABLE IF NOT EXISTS events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    agent_id uuid,
    session_id uuid,
    kind text NOT NULL,
    severity text NOT NULL DEFAULT 'info',
    message text NOT NULL,
    data jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `ALTER TABLE agents ADD COLUMN IF NOT EXISTS signing_key text`,
  `CREATE TABLE IF NOT EXISTS exam_attempts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    session_id uuid REFERENCES study_sessions(id) ON DELETE CASCADE,
    score integer NOT NULL,
    passed boolean NOT NULL DEFAULT false,
    answers jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
  )`,
  `CREATE INDEX IF NOT EXISTS exam_attempts_session_idx ON exam_attempts (session_id)`,
  `CREATE INDEX IF NOT EXISTS auth_sessions_token_idx ON auth_sessions (token_hash)`,
  `CREATE INDEX IF NOT EXISTS agents_user_idx ON agents (user_id)`,
  `CREATE INDEX IF NOT EXISTS study_sessions_user_started_idx ON study_sessions (user_id, started_at DESC)`,
  `CREATE INDEX IF NOT EXISTS allowlist_user_idx ON allowlist_rules (user_id)`,
  `CREATE INDEX IF NOT EXISTS app_rules_user_idx ON app_rules (user_id)`,
  `CREATE INDEX IF NOT EXISTS commands_agent_status_idx ON commands (agent_id, status)`,
  `CREATE INDEX IF NOT EXISTS events_user_created_idx ON events (user_id, created_at DESC)`,
];
