import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "@/db/schema";
import { applyDdl, type Db } from "@/lib/db";
import { applyAiPatch, callHosted, examIsOpen, getAiStored, toPublic } from "@/lib/ai-config";
import { decryptKey, encryptKey, keyHint } from "@/lib/ai-crypto";

let db: Db;
let userId: string;

beforeAll(async () => {
  process.env.SENTRA_AI_SECRET = "test-secret-that-is-long-enough-for-scrypt";
  const client = new PGlite();
  db = drizzle(client, { schema }) as unknown as Db;
  await applyDdl(db);
});

beforeEach(async () => {
  await db.delete(schema.agents);
  await db.delete(schema.settings);
  await db.delete(schema.users);
  const [user] = await db
    .insert(schema.users)
    .values({ email: `ai${Date.now()}@y.co`, passwordHash: "x" })
    .returning();
  userId = user.id;
});

describe("the key never leaves the server", () => {
  it("encrypts and decrypts without storing the plain text", async () => {
    const plain = "sk-live-abcdef123456";
    const cipher = encryptKey(plain);
    expect(cipher).not.toContain(plain);
    expect(decryptKey(cipher)).toBe(plain);
    expect(keyHint(plain)).toBe("…3456");
  });

  it("returns only the hint and hasKey to the browser", async () => {
    await applyAiPatch(db, userId, { mode: "hosted", apiKey: "sk-live-abcdef123456", model: "gpt-4o-mini" });
    const view = toPublic(await getAiStored(db, userId));
    const serialised = JSON.stringify(view);
    expect(serialised).not.toContain("sk-live-abcdef123456");
    expect(view.hasKey).toBe(true);
    expect(view.keyHint).toBe("…3456");
    expect(view.ready).toBe(true);
  });

  it("switching back to local keeps the key but stops using it", async () => {
    await applyAiPatch(db, userId, { mode: "hosted", apiKey: "sk-1-abcdefgh", model: "m" });
    const stored = await applyAiPatch(db, userId, { mode: "local" });
    expect(stored.mode).toBe("local");
    expect(toPublic(stored).hasKey).toBe(true);
    expect(toPublic(stored).ready).toBe(true);
  });
});

describe("hosted readiness", () => {
  it("hosted without a key is not ready, and says which piece is missing", async () => {
    await applyAiPatch(db, userId, { mode: "hosted", model: "gpt-4o-mini" });
    const view = toPublic(await getAiStored(db, userId));
    expect(view.ready).toBe(false);
    expect(view.reason).toBe("no_key");
  });
});

describe("provider failures are named, never turned into answers", () => {
  it("a rejected key is reported as such", async () => {
    await applyAiPatch(db, userId, { mode: "hosted", apiKey: "sk-bad-12345678", model: "m" });
    const stored = await getAiStored(db, userId);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("nope", { status: 401 })));
    const result = await callHosted(stored, [{ role: "user", content: "hi" }]);
    vi.unstubAllGlobals();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe("hosted_key_rejected");
  });

  it("a quota answer is reported as quota", async () => {
    await applyAiPatch(db, userId, { mode: "hosted", apiKey: "sk-bad-12345678", model: "m" });
    const stored = await getAiStored(db, userId);
    vi.stubGlobal("fetch", vi.fn(async () => new Response("slow down", { status: 429 })));
    const result = await callHosted(stored, [{ role: "user", content: "hi" }]);
    vi.unstubAllGlobals();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe("hosted_quota");
  });

  it("an empty answer is an error, not an answer", async () => {
    await applyAiPatch(db, userId, { mode: "hosted", apiKey: "sk-ok-12345678", model: "m" });
    const stored = await getAiStored(db, userId);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ choices: [] }), { status: 200 })));
    const result = await callHosted(stored, [{ role: "user", content: "hi" }]);
    vi.unstubAllGlobals();
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toBe("hosted_empty");
  });

  it("a good answer comes back with the provider's model", async () => {
    await applyAiPatch(db, userId, { mode: "hosted", apiKey: "sk-ok-12345678", model: "m" });
    const stored = await getAiStored(db, userId);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(JSON.stringify({ model: "gpt-4o-mini", choices: [{ message: { content: "تمام" } }] }), {
          status: 200,
        }),
      ),
    );
    const result = await callHosted(stored, [{ role: "user", content: "hi" }]);
    vi.unstubAllGlobals();
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.answer).toBe("تمام");
      expect(result.model).toBe("gpt-4o-mini");
    }
  });
});

describe("the exam rule", () => {
  it("an exam in progress is detected before any AI call", async () => {
    await db.insert(schema.agents).values({ userId, name: "laptop", tokenHash: "t", status: { mode: "EXAM_MODE" } as never });
    expect(await examIsOpen(db, userId)).toBe(true);
  });

  it("no exam means the tutor is available", async () => {
    await db.insert(schema.agents).values({ userId, name: "laptop", tokenHash: "t", status: { mode: "STUDY_MODE" } as never });
    expect(await examIsOpen(db, userId)).toBe(false);
  });
});
