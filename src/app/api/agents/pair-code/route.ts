import { assertSameOrigin, rateLimit, route } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { randomCode, sha256Hex } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { pairingCodes } from "@/db/schema";
import { logEvent } from "@/lib/store";

export const runtime = "nodejs";

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const db = await getDb();
  const user = await requireUser(db);
  rateLimit(`pair-code:${user.id}`, 10, 60_000);

  const code = randomCode(8);
  const expiresAt = new Date(Date.now() + 15 * 60_000);
  await db.insert(pairingCodes).values({ userId: user.id, codeHash: await sha256Hex(code), expiresAt });
  await logEvent(db, { userId: user.id, kind: "agent.pair_code_created", message: "Pairing code created" });
  return { code: `${code.slice(0, 4)}-${code.slice(4)}`, expiresAt };
});
