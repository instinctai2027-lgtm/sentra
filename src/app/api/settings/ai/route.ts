import { assertSameOrigin, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { applyAiPatch, getAiStored, toPublic } from "@/lib/ai-config";
import { logEvent } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The browser learns whether a key exists, never the key itself. */
export const GET = route(async () => {
  const db = await getDb();
  const user = await requireUser(db);
  return { ai: toPublic(await getAiStored(db, user.id)) };
});

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const db = await getDb();
  const user = await requireUser(db);
  const body = await readJson(req);
  const stored = await applyAiPatch(db, user.id, body);
  await logEvent(db, {
    userId: user.id,
    kind: "ai.settings",
    message: `Senna source set to ${stored.mode}`,
  });
  return { ai: toPublic(stored) };
});
