import { assertSameOrigin, route } from "@/lib/api";
import { destroyAuthSession } from "@/lib/auth";
import { getDb } from "@/lib/db";

export const runtime = "nodejs";

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const db = await getDb();
  await destroyAuthSession(db);
  return { ok: true };
});
