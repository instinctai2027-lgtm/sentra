import { and, asc, eq } from "drizzle-orm";
import { allowlistRules } from "@/db/schema";
import { assertSameOrigin, HttpError, readJson, route } from "@/lib/api";
import { isUuid, requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { logEvent, refreshActiveConfig } from "@/lib/store";
import { normalizeDomain, parseCategory, parseString } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async () => {
  const db = await getDb();
  const user = await requireUser(db);
  const rows = await db
    .select()
    .from(allowlistRules)
    .where(eq(allowlistRules.userId, user.id))
    .orderBy(asc(allowlistRules.category), asc(allowlistRules.pattern));
  return { rules: rows };
});

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const db = await getDb();
  const user = await requireUser(db);
  const body = await readJson(req);
  const category = parseCategory(body.category, "always");
  const { pattern, kind } = normalizeDomain(body.pattern);
  const note = body.note === undefined || body.note === null ? null : parseString(body.note, "note", 200);

  const [row] = await db
    .insert(allowlistRules)
    .values({ userId: user.id, category, pattern, kind, note, enabled: true })
    .onConflictDoUpdate({
      target: [allowlistRules.userId, allowlistRules.pattern],
      set: { enabled: true, category, kind, note },
    })
    .returning();

  const pushed = await refreshActiveConfig(db, user.id);
  await logEvent(db, {
    userId: user.id,
    kind: "allowlist.added",
    message: `Allow ${pattern} (${kind}) in ${category}`,
    data: { pattern, kind, category, pushedLive: pushed },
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
    .delete(allowlistRules)
    .where(and(eq(allowlistRules.id, id), eq(allowlistRules.userId, user.id)))
    .returning({ pattern: allowlistRules.pattern });
  if (deleted.length === 0) throw new HttpError(404, "rule_not_found");
  const pushed = await refreshActiveConfig(db, user.id);
  await logEvent(db, {
    userId: user.id,
    kind: "allowlist.removed",
    message: `Removed ${deleted[0]!.pattern}`,
    data: { pushedLive: pushed },
  });
  return { ok: true, pushedLive: pushed };
});
