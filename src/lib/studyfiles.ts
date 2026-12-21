import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { and, desc, eq } from "drizzle-orm";
import { studyFiles } from "@/db/schema";
import type { Db } from "./db";
import { HttpError } from "./api";
import { enqueueCommand, logEvent } from "./store";

/** What a file may be. Anything else is refused before it is even stored. */
export const ALLOWED_EXTENSIONS = new Set([
  ".pdf", ".png", ".jpg", ".jpeg", ".webp", ".heic", ".txt", ".md", ".docx", ".pptx", ".xlsx",
]);

export const MAX_FILE_BYTES = 25 * 1024 * 1024;

/** Reasons shown in the dashboard. Arabic first, because that is what he reads. */
export const REASONS = {
  rejectedNotStudy: {
    ar: "الملف مرفوض: المحتوى مش مادة دراسية.",
    en: "Rejected: the content is not study material.",
  },
  rejectedType: {
    ar: "الملف مرفوض: نوع الملف مش مسموح.",
    en: "Rejected: this file type is not allowed.",
  },
  rejectedTooLarge: {
    ar: "الملف أكبر من الحد المسموح (25 ميجابايت).",
    en: "The file is larger than the 25 MB limit.",
  },
  pendingModelOffline: {
    ar: "الملف محتجز لحد ما يتأكد: مفيش موديل محلي شغّال على اللابتوب.",
    en: "Held for review: no local model is running on the laptop.",
  },
  pendingReview: {
    ar: "الملف محتجز لحد ما يتم فحص المحتوى.",
    en: "Held until the content check runs.",
  },
  approved: {
    ar: "تم قبول الملف كمادة دراسية.",
    en: "Accepted as study material.",
  },
} as const;

export function filesRoot(): string {
  return process.env.STUDY_FILES_DIR?.trim() || path.join(process.cwd(), ".study-files");
}

export function quarantinePath(id: string): string {
  return path.join(filesRoot(), "quarantine", id);
}

export function approvedPath(id: string, filename: string): string {
  const safe = filename.replace(/[^\w.\-]+/g, "_").slice(0, 120) || "file";
  return path.join(filesRoot(), "approved", `${id}-${safe}`);
}

export function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf(".");
  return dot === -1 ? "" : filename.slice(dot).toLowerCase();
}

/** Type gate: refuses executables, installers, archives and anything unrecognised. */
export function assertAllowedType(filename: string, byteSize: number): string {
  const extension = extensionOf(filename);
  if (!ALLOWED_EXTENSIONS.has(extension)) {
    throw new HttpError(415, "file_type_not_allowed", REASONS.rejectedType.ar);
  }
  if (byteSize > MAX_FILE_BYTES) {
    throw new HttpError(413, "file_too_large", REASONS.rejectedTooLarge.ar);
  }
  return extension;
}

export type UploadInput = {
  userId: string;
  filename: string;
  mimeType: string;
  bytes: Buffer;
  source: "phone" | "laptop";
};

/**
 * Stores the file in quarantine and asks the laptop to classify it. Nothing is
 * readable from the dashboard until a verdict approves it.
 */
export async function acceptUpload(db: Db, input: UploadInput) {
  const extension = assertAllowedType(input.filename, input.bytes.byteLength);
  const id = randomUUID();
  const storagePath = quarantinePath(id);
  await mkdir(path.dirname(storagePath), { recursive: true });
  await writeFile(storagePath, input.bytes, { mode: 0o600 });

  const [row] = await db
    .insert(studyFiles)
    .values({
      id,
      userId: input.userId,
      filename: input.filename.slice(0, 200),
      mimeType: input.mimeType || "application/octet-stream",
      byteSize: input.bytes.byteLength,
      sha256: sha256(input.bytes),
      source: input.source,
      status: "pending",
      reasonAr: REASONS.pendingReview.ar,
      reasonEn: REASONS.pendingReview.en,
      storagePath,
    })
    .returning();

  const agents = await db.query?.agents;
  void agents;
  await logEvent(db, {
    userId: input.userId,
    kind: "file.received",
    message: `Received ${input.filename} from ${input.source} (${extension}, quarantined)`,
    data: { fileId: id },
  });
  return row!;
}

/** Queues the content check on the laptop that will read the file. */
export async function requestCheck(db: Db, userId: string, agentId: string, file: {
  id: string;
  filename: string;
  mimeType: string;
  byteSize: number;
  sha256: string;
}) {
  return enqueueCommand(db, {
    userId,
    agentId,
    type: "classify_file",
    payload: {
      fileId: file.id,
      filename: file.filename,
      mimeType: file.mimeType,
      byteSize: file.byteSize,
      sha256: file.sha256,
    },
    ttlSeconds: 3600,
  });
}

export type Verdict = {
  fileId: string;
  study: boolean;
  kind?: string;
  reasonAr?: string;
  reasonEn?: string;
  excerpt?: string;
  modelOffline?: boolean;
};

/**
 * Applies the laptop's verdict. Approved files move out of quarantine; a rejected
 * file keeps its bytes quarantined and can never be downloaded.
 */
export async function applyVerdict(db: Db, userId: string, verdict: Verdict) {
  const [row] = await db
    .select()
    .from(studyFiles)
    .where(and(eq(studyFiles.id, verdict.fileId), eq(studyFiles.userId, userId)))
    .limit(1);
  if (!row) throw new HttpError(404, "file_not_found");

  if (verdict.modelOffline) {
    const [held] = await db
      .update(studyFiles)
      .set({ status: "pending", reasonAr: REASONS.pendingModelOffline.ar, reasonEn: REASONS.pendingModelOffline.en })
      .where(eq(studyFiles.id, row.id))
      .returning();
    return held!;
  }

  if (!verdict.study) {
    const [updated] = await db
      .update(studyFiles)
      .set({
        status: "rejected",
        reasonAr: verdict.reasonAr || REASONS.rejectedNotStudy.ar,
        reasonEn: verdict.reasonEn || REASONS.rejectedNotStudy.en,
        kind: verdict.kind ?? null,
        excerpt: verdict.excerpt?.slice(0, 2000) ?? null,
        reviewedBy: "laptop-content-check",
        reviewedAt: new Date(),
      })
      .where(eq(studyFiles.id, row.id))
      .returning();
    await logEvent(db, {
      userId,
      kind: "file.rejected",
      message: `Rejected ${row.filename}: ${verdict.reasonAr || REASONS.rejectedNotStudy.ar}`,
      data: { fileId: row.id },
    });
    return updated!;
  }

  const destination = approvedPath(row.id, row.filename);
  await mkdir(path.dirname(destination), { recursive: true });
  const bytes = await readFile(row.storagePath).catch(() => null);
  if (bytes) await writeFile(destination, bytes, { mode: 0o600 });

  const [updated] = await db
    .update(studyFiles)
    .set({
      status: "approved",
      reasonAr: verdict.reasonAr || REASONS.approved.ar,
      reasonEn: verdict.reasonEn || REASONS.approved.en,
      kind: verdict.kind ?? null,
      excerpt: verdict.excerpt?.slice(0, 2000) ?? null,
      storagePath: bytes ? destination : row.storagePath,
      reviewedBy: "laptop-content-check",
      reviewedAt: new Date(),
    })
    .where(eq(studyFiles.id, row.id))
    .returning();
  await logEvent(db, {
    userId,
    kind: "file.approved",
    message: `Accepted ${row.filename} as study material`,
    data: { fileId: row.id },
  });
  return updated!;
}

export async function listFiles(db: Db, userId: string) {
  return db
    .select({
      id: studyFiles.id,
      filename: studyFiles.filename,
      mimeType: studyFiles.mimeType,
      byteSize: studyFiles.byteSize,
      source: studyFiles.source,
      status: studyFiles.status,
      reasonAr: studyFiles.reasonAr,
      reasonEn: studyFiles.reasonEn,
      kind: studyFiles.kind,
      createdAt: studyFiles.createdAt,
    })
    .from(studyFiles)
    .where(eq(studyFiles.userId, userId))
    .orderBy(desc(studyFiles.createdAt))
    .limit(200);
}

/** A download is allowed only for an approved file. */
export async function approvedFileFor(db: Db, userId: string, id: string) {
  const [row] = await db
    .select()
    .from(studyFiles)
    .where(and(eq(studyFiles.id, id), eq(studyFiles.userId, userId)))
    .limit(1);
  if (!row || row.status !== "approved") throw new HttpError(404, "file_not_available");
  return row;
}
