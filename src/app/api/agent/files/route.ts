import { readFile } from "node:fs/promises";
import { and, eq, isNull } from "drizzle-orm";
import { agents, studyFiles } from "@/db/schema";
import { HttpError, route } from "@/lib/api";
import { safeEqual, sha256Hex } from "@/lib/crypto";
import { getDb, type Db } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

async function authenticate(db: Db, req: Request) {
  const header = req.headers.get("authorization") ?? "";
  const match = /^Bearer\s+([0-9a-f-]{36})\.([A-Za-z0-9_-]{16,})$/.exec(header);
  if (!match) throw new HttpError(401, "missing_agent_token");
  const [agent] = await db.select().from(agents).where(eq(agents.id, match[1]!)).limit(1);
  if (!agent || agent.revokedAt) throw new HttpError(401, "unknown_agent");
  if (!safeEqual(await sha256Hex(match[2]!), agent.tokenHash)) throw new HttpError(401, "bad_agent_token");
  return agent;
}

/**
 * The laptop reads a quarantined file here so it can classify the content.
 * Only a pending file of this agent's own user is served, and only to the agent.
 */
export const GET = route(async (req) => {
  const db = await getDb();
  const agent = await authenticate(db, req);
  const id = new URL(req.url).searchParams.get("id") ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(400, "bad_file_id");
  const [row] = await db
    .select()
    .from(studyFiles)
    .where(and(eq(studyFiles.id, id), eq(studyFiles.userId, agent.userId), isNull(studyFiles.reviewedAt)))
    .limit(1);
  if (!row) throw new HttpError(404, "file_not_pending");
  const bytes = await readFile(row.storagePath);
  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": row.mimeType,
      "x-file-name": encodeURIComponent(row.filename),
      "x-file-sha256": row.sha256,
      "cache-control": "private, no-store",
    },
  });
});
