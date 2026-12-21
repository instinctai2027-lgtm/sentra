import { readFile } from "node:fs/promises";
import { HttpError, route } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { approvedFileFor } from "@/lib/studyfiles";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The one link that works from the phone. Only an approved file downloads; a
 * pending or rejected one answers 404 so it can never be read.
 */
export const GET = route(async (req) => {
  const db = await getDb();
  const user = await requireUser(db);
  const id = new URL(req.url).searchParams.get("id") ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new HttpError(400, "bad_file_id");
  const row = await approvedFileFor(db, user.id, id);
  const bytes = await readFile(row.storagePath);
  const safeName = row.filename.replace(/["\\]/g, "");
  return new Response(new Uint8Array(bytes), {
    headers: {
      "content-type": row.mimeType,
      "content-disposition": `inline; filename="${safeName}"`,
      "cache-control": "private, no-store",
    },
  });
});
