import { and, eq, isNull } from "drizzle-orm";
import { agents } from "@/db/schema";
import { assertSameOrigin, HttpError, rateLimit, route } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { acceptUpload, listFiles, requestCheck } from "@/lib/studyfiles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async () => {
  const db = await getDb();
  const user = await requireUser(db);
  return { files: await listFiles(db, user.id) };
});

/**
 * Phone upload and laptop picker both land here. The file is quarantined first,
 * then the paired laptop is asked to classify its content. Nothing is readable
 * until that check approves it.
 */
export const POST = route(async (req) => {
  assertSameOrigin(req);
  const db = await getDb();
  const user = await requireUser(db);
  rateLimit(`files:${user.id}`, 30, 60_000);

  const form = await req.formData();
  const file = form.get("file");
  if (!(file instanceof File)) throw new HttpError(400, "missing_file");
  const source = form.get("source") === "laptop" ? "laptop" : "phone";
  const bytes = Buffer.from(await file.arrayBuffer());

  const row = await acceptUpload(db, {
    userId: user.id,
    filename: file.name || "upload",
    mimeType: file.type || "application/octet-stream",
    bytes,
    source,
  });

  const [agent] = await db
    .select({ id: agents.id })
    .from(agents)
    .where(and(eq(agents.userId, user.id), isNull(agents.revokedAt)))
    .limit(1);

  let checkQueued = false;
  if (agent) {
    await requestCheck(db, user.id, agent.id, row);
    checkQueued = true;
  }

  return {
    file: {
      id: row.id,
      filename: row.filename,
      byteSize: row.byteSize,
      status: row.status,
      reasonAr: row.reasonAr,
      source: row.source,
    },
    checkQueued,
  };
});
