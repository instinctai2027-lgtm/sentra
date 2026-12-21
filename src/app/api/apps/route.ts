import { and, asc, eq } from "drizzle-orm";
import { appRules } from "@/db/schema";
import { assertSameOrigin, HttpError, readJson, route } from "@/lib/api";
import { isUuid, requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { logEvent, refreshActiveConfig } from "@/lib/store";
import { normalizeAppMatch, parseCategory, parseString } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async () => {
  const db = await getDb();
  const user = await requireUser(db);
  const rows = await db
    .select()
    .from(appRules)
    .where(eq(appRules.userId, user.id))
    .orderBy(asc(appRules.category), asc(appRules.name));
  return { rules: rows };
});

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const db = await getDb();
  const user = await requireUser(db);
  const body = await readJson(req);
  const category = parseCategory(body.category, "always");
  const name = parseString(body.name, "name", 80);
  const match = normalizeAppMatch(body.match);

  const [row] = await db
    .insert(appRules)
    .values({ userId: user.id, category, name, match, enabled: true })
    .onConflictDoUpdate({ target: [appRules.userId, appRules.match], set: { enabled: true, category, name } })
    .returning();

  const pushed = await refreshActiveConfig(db, user.id);
  await logEvent(db, {
    userId: user.id,
    kind: "app.added",
    message: `Allow application ${name} (${match}) in ${category}`,
    data: { pushedLive: pushed },
  });
  return { rule: row, pushedLive: pushed };
});

export const DELETE = route(async (req) => {
  assertSameOrigin(req);
  const db = await getDb();
  const user = await requireUser(db);
  const url = new URL(req.url);
  const id = url.searchParams.get("id");
  if (!isUuid(id)) throw new HttpError(400, "invalid_id");
  const deleted = await db
    .delete(appRules)
    .where(and(eq(appRules.id, id), eq(appRules.userId, user.id)))
    .returning({ name: appRules.name });
  if (deleted.length === 0) throw new HttpError(404, "rule_not_found");
  const pushed = await refreshActiveConfig(db, user.id);
  await logEvent(db, {
    userId: user.id,
    kind: "app.removed",
    message: `Removed application ${deleted[0]!.name}`,
    data: { pushedLive: pushed },
  });
  return { ok: true, pushedLive: pushed };
});
