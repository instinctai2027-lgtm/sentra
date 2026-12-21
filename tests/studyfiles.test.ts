import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { eq } from "drizzle-orm";
import * as schema from "@/db/schema";
import { applyDdl, type Db } from "@/lib/db";
import {
  acceptUpload,
  assertAllowedType,
  applyVerdict,
  approvedFileFor,
  listFiles,
  MAX_FILE_BYTES,
} from "@/lib/studyfiles";

let db: Db;
let userId: string;

beforeAll(async () => {
  // One database for the whole file: a fresh PGlite per test is what makes the
  // worker run out of memory.
  const client = new PGlite();
  db = drizzle(client, { schema }) as unknown as Db;
  await applyDdl(db);
});

beforeEach(async () => {
  await db.delete(schema.studyFiles);
  const [user] = await db.insert(schema.users).values({ email: `x${Date.now()}@y.co`, passwordHash: "x" }).returning();
  userId = user!.id;
  process.env.STUDY_FILES_DIR = await mkdtemp(path.join(tmpdir(), "sl-files-"));
});

function upload(filename: string, body = "lesson text", source: "phone" | "laptop" = "phone") {
  return acceptUpload(db, {
    userId,
    filename,
    mimeType: "application/pdf",
    bytes: Buffer.from(body),
    source,
  });
}

describe("study file intake", () => {
  it("refuses an executable before storing anything", async () => {
    await expect(upload("installer.exe")).rejects.toThrow(/file_type_not_allowed/);
    expect(await listFiles(db, userId)).toHaveLength(0);
  });

  it("refuses a file over the size limit", () => {
    // Checks the gate directly: allocating a real 25 MB buffer only to reject it would
    // just make the test worker swap.
    expect(() => assertAllowedType("big.pdf", MAX_FILE_BYTES + 1)).toThrow(/file_too_large/);
    expect(() => assertAllowedType("ok.pdf", MAX_FILE_BYTES - 1)).not.toThrow();
  });

  it("quarantines a new file and keeps it unreadable", async () => {
    const row = await upload("worksheet.pdf");
    expect(row.status).toBe("pending");
    expect(row.reasonAr).toContain("محتجز");
    const stored = await readFile(row.storagePath, "utf8");
    expect(stored).toBe("lesson text");
    await expect(approvedFileFor(db, userId, row.id)).rejects.toThrow(/file_not_available/);
  });

  it("makes a file readable only after the laptop approves it", async () => {
    const row = await upload("worksheet.pdf", "worksheet body");
    const verdict = await applyVerdict(db, userId, { fileId: row.id, study: true, kind: "worksheet" });
    expect(verdict.status).toBe("approved");
    const approved = await approvedFileFor(db, userId, row.id);
    expect(await readFile(approved.storagePath, "utf8")).toBe("worksheet body");
    expect(approved.storagePath).not.toBe(row.storagePath);
  });

  it("keeps a rejected file quarantined and unreadable, with the Arabic reason", async () => {
    const row = await upload("game.pdf", "game walkthrough");
    const verdict = await applyVerdict(db, userId, {
      fileId: row.id,
      study: false,
      kind: "entertainment",
      reasonAr: "ده محتوى لعبة مش مادة دراسية",
    });
    expect(verdict.status).toBe("rejected");
    expect(verdict.reasonAr).toBe("ده محتوى لعبة مش مادة دراسية");
    await expect(approvedFileFor(db, userId, row.id)).rejects.toThrow(/file_not_available/);
  });

  it("holds the file when the local model is offline", async () => {
    const row = await upload("worksheet.pdf");
    const verdict = await applyVerdict(db, userId, { fileId: row.id, study: false, modelOffline: true });
    expect(verdict.status).toBe("pending");
    expect(verdict.reasonAr).toContain("موديل");
    await expect(approvedFileFor(db, userId, row.id)).rejects.toThrow(/file_not_available/);
  });

  it("never lets one user read another user's file", async () => {
    const row = await upload("worksheet.pdf");
    await applyVerdict(db, userId, { fileId: row.id, study: true });
    const [other] = await db.insert(schema.users).values({ email: "z@y.co", passwordHash: "x" }).returning();
    await expect(approvedFileFor(db, other!.id, row.id)).rejects.toThrow(/file_not_available/);
    expect(await listFiles(db, other!.id)).toHaveLength(0);
  });

  it("records where a file came from", async () => {
    const row = await upload("notes.pdf", "notes", "laptop");
    expect(row.source).toBe("laptop");
    const [stored] = await db.select().from(schema.studyFiles).where(eq(schema.studyFiles.id, row.id));
    expect(stored?.source).toBe("laptop");
  });
});
