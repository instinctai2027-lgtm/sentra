import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { eq, getTableName } from "drizzle-orm";
import * as schema from "@/db/schema";
import { applyDdl, type Db } from "@/lib/db";
import { normalizeDomain, normalizeAppMatch } from "@/lib/validation";
import { summarizeSessions } from "@/lib/store";

async function freshDb(): Promise<Db> {
  const client = new PGlite();
  const db = drizzle(client, { schema }) as unknown as Db;
  await applyDdl(db);
  return db;
}

describe("database", () => {
  it("creates every table the drizzle schema declares", async () => {
    const db = await freshDb();
    const result = await db.execute(
      sql`select table_name from information_schema.tables where table_schema = 'public'`,
    );
    const names = new Set(result.rows.map((row) => String((row as Record<string, unknown>).table_name)));
    for (const table of Object.values(schema.schema)) {
      const name = getTableName(table as never);
      expect(names.has(name), `missing table ${name}`).toBe(true);
    }
  });

  it("is idempotent: applying the DDL twice does not fail", async () => {
    const db = await freshDb();
    await expect(applyDdl(db)).resolves.toBeUndefined();
  });

  it("round-trips a user, settings and a session", async () => {
    const db = await freshDb();
    const [user] = await db
      .insert(schema.users)
      .values({ email: "a@b.co", passwordHash: "pbkdf2$sha256$1$x$y" })
      .returning();
    await db.insert(schema.settings).values({ userId: user!.id, data: { defaultSessionMinutes: 45 } });
    const [session] = await db
      .insert(schema.studySessions)
      .values({ userId: user!.id, category: "programming", plannedMinutes: 45, status: "active" })
      .returning();
    const rows = await db.select().from(schema.studySessions).where(eq(schema.studySessions.userId, user!.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.category).toBe("programming");
    expect(session!.id).toBe(rows[0]!.id);
  });

  it("enforces the unique allowlist rule per user", async () => {
    const db = await freshDb();
    const [user] = await db.insert(schema.users).values({ email: "c@d.co", passwordHash: "x" }).returning();
    await db.insert(schema.allowlistRules).values({ userId: user!.id, pattern: "github.com", kind: "suffix" });
    await expect(
      db.insert(schema.allowlistRules).values({ userId: user!.id, pattern: "github.com", kind: "suffix" }),
    ).rejects.toThrow();
  });
});

describe("allowlist validation", () => {
  it("normalizes and classifies entries", () => {
    expect(normalizeDomain("https://Docs.Python.org/3")).toEqual({ pattern: "docs.python.org", kind: "exact" });
    expect(normalizeDomain("*.github.com")).toEqual({ pattern: "github.com", kind: "suffix" });
    expect(normalizeDomain("1.2.3.4")).toEqual({ pattern: "1.2.3.4", kind: "ip" });
  });

  it("rejects bypass-shaped input", () => {
    expect(normalizeDomain("example.com/x?y=1")).toEqual({ pattern: "example.com", kind: "exact" });
    for (const bad of ["", "com", "*.com", "a b.com", "*", "http://", "example..com"]) {
      expect(() => normalizeDomain(bad)).toThrow();
    }
    expect(() => normalizeAppMatch("../../etc/passwd")).toThrow();
    expect(() => normalizeAppMatch("chrome")).toThrow();
  });
});

describe("statistics", () => {
  it("sums today, the week and the streak", () => {
    const now = new Date("2026-12-21T18:00:00+02:00");
    const row = (startedAt: string, seconds: number) => ({
      id: startedAt,
      userId: "u",
      agentId: null,
      category: "programming",
      plannedMinutes: 60,
      status: "completed",
      startedAt: new Date(startedAt),
      endedAt: new Date(new Date(startedAt).getTime() + seconds * 1000),
      enforcedSeconds: seconds,
      endedReason: "scheduled_end",
      stats: null,
    });
    const stats = summarizeSessions(
      [row("2026-12-21T10:00:00+02:00", 1800), row("2026-12-20T10:00:00+02:00", 1200), row("2026-12-18T10:00:00+02:00", 600)],
      now,
    );
    expect(stats.todaySeconds).toBe(1800);
    expect(stats.weekSeconds).toBe(3600);
    expect(stats.streakDays).toBe(2);
  });
});
