import { assertSameOrigin, rateLimit, route } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { activeCodes, createActivationCode } from "@/lib/activation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A fresh activation code for the signed-in account. Shown once, never stored raw. */
export const POST = route(async (req) => {
  assertSameOrigin(req);
  const db = await getDb();
  const user = await requireUser(db);
  rateLimit(`activation:${user.id}`, 10, 60_000);
  return createActivationCode(db, user.id);
});

/** What is still outstanding, so the page can say "code valid until ...". */
export const GET = route(async () => {
  const db = await getDb();
  const user = await requireUser(db);
  return { codes: await activeCodes(db, user.id) };
});
