import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { applyDdl, type Db } from "@/lib/db";
import { beginExamLockdown, endExamLockdown } from "@/lib/exam-lockdown";

let db: Db;
let userId: string;
let agentId: string;

beforeAll(async () => {
  const client = new PGlite();
  db = drizzle(client, { schema }) as unknown as Db;
  await applyDdl(db);
});

beforeEach(async () => {
  await db.delete(schema.commands);
  await db.delete(schema.agents);
  const [user] = await db
    .insert(schema.users)
    .values({ email: `l${Date.now()}@y.co`, passwordHash: "x" })
    .returning();
  userId = user!.id;
  const [agent] = await db
    .insert(schema.agents)
    .values({ userId, name: "laptop", tokenHash: `t${Date.now()}` })
    .returning();
  agentId = agent!.id;
});

describe("exam lockdown is one place", () => {
  it("queues enter_exam before any question is shown", async () => {
    const result = await beginExamLockdown(db, userId, null);
    expect(result.queued).toBe(true);
    const rows = await db.select().from(schema.commands).where(eq(schema.commands.agentId, agentId));
    expect(rows.map((row) => row.type)).toEqual(["enter_exam"]);
    expect((rows[0]!.payload as { aiDisabled: boolean }).aiDisabled).toBe(true);
  });

  it("queues exit_exam when the paper ends", async () => {
    await beginExamLockdown(db, userId, null);
    const ended = await endExamLockdown(db, userId, null);
    expect(ended).toBe(true);
    const rows = await db.select().from(schema.commands).where(eq(schema.commands.agentId, agentId));
    expect(rows.map((row) => row.type).sort()).toEqual(["enter_exam", "exit_exam"]);
  });

  it("reports plainly when no laptop is paired", async () => {
    await db.delete(schema.agents);
    const result = await beginExamLockdown(db, userId, null);
    expect(result.queued).toBe(false);
    expect(result.agentId).toBeNull();
  });
});
