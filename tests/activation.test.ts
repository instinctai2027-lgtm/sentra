import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { applyDdl, type Db } from "@/lib/db";
import { createActivationCode, formatCode, normaliseCode, redeemActivationCode } from "@/lib/activation";

let db: Db;
let userId: string;

let client: PGlite;

beforeAll(() => {
  // One PGlite per file: a fresh instance per test exhausts the worker.
  client = new PGlite();
});

beforeEach(async () => {
  await client.exec("drop schema public cascade; create schema public;");
  db = drizzle(client, { schema }) as unknown as Db;
  await applyDdl(db);
  const [user] = await db.insert(schema.users).values({ email: "a@b.co", passwordHash: "x" }).returning();
  userId = user!.id;
});

const device = { name: "Laptop", platform: "windows" as const, version: "0.1.0" };

describe("activation codes", () => {
  it("is long, grouped and normalises what a person types", () => {
    const raw = "ABCDE12345FGHJK67890MNPQR12345STVWX9"; // exactly 40
    const formatted = formatCode(raw);
    expect(formatted.split("-")).toHaveLength(8);
    expect(normaliseCode(formatted.toLowerCase())).toBe(raw);
    // Dashes, spaces and lower case do not matter; anything else is dropped.
    expect(normaliseCode(" abcd-1234 ")).toBe("ABCD1234");
  });

  it("links a device and returns the agent credentials", async () => {
    const { code } = await createActivationCode(db, userId);
    const result = await redeemActivationCode(db, { ...device, code });
    expect(result.userId).toBe(userId);
    expect(result.token.length).toBeGreaterThan(20);
    const [agent] = await db.select().from(schema.agents).where(eq(schema.agents.id, result.agentId));
    expect(agent!.name).toBe("Laptop");
    expect(agent!.platform).toBe("windows");
  });

  it("refuses a second use of the same code", async () => {
    const { code } = await createActivationCode(db, userId);
    await redeemActivationCode(db, { ...device, code });
    await expect(redeemActivationCode(db, { ...device, code })).rejects.toThrow(/invalid_or_expired_code/);
  });

  it("refuses an expired code", async () => {
    const { code } = await createActivationCode(db, userId, -1);
    await expect(redeemActivationCode(db, { ...device, code })).rejects.toThrow(/invalid_or_expired_code/);
  });

  it("refuses a code of the wrong length before touching the database", async () => {
    await expect(redeemActivationCode(db, { ...device, code: "SHORT" })).rejects.toThrow(/code_wrong_length/);
  });

  it("keeps only a hash, never the code itself", async () => {
    const { code } = await createActivationCode(db, userId);
    const rows = await db.select().from(schema.pairingCodes).where(eq(schema.pairingCodes.userId, userId));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.codeHash).not.toContain(normaliseCode(code).slice(0, 8));
    expect(rows[0]!.codeHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("gives every code its own value", async () => {
    const first = await createActivationCode(db, userId);
    const second = await createActivationCode(db, userId);
    expect(first.code).not.toBe(second.code);
  });
});
