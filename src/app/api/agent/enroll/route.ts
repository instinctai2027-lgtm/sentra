import { and, eq, gt, isNull } from "drizzle-orm";
import { agents, pairingCodes } from "@/db/schema";
import { clientIp, HttpError, rateLimit, readJson, route } from "@/lib/api";
import { randomToken, sha256Hex } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { logEvent } from "@/lib/store";
import { parseString } from "@/lib/validation";

export const runtime = "nodejs";

export const POST = route(async (req) => {
  rateLimit(`enroll:${clientIp(req)}`, 20, 60_000);
  const db = await getDb();
  const body = await readJson(req);
  const rawCode = parseString(body.code, "code", 32).toUpperCase().replace(/[^A-Z0-9]/g, "");
  const name = parseString(body.name, "name", 64);
  const platform = body.platform === "sim" ? "sim" : "windows";
  const version = typeof body.version === "string" ? body.version.slice(0, 32) : null;

  const codeHash = await sha256Hex(rawCode);
  const [pairing] = await db
    .select()
    .from(pairingCodes)
    .where(
      and(
        eq(pairingCodes.codeHash, codeHash),
        isNull(pairingCodes.usedAt),
        gt(pairingCodes.expiresAt, new Date()),
      ),
    )
    .limit(1);
  if (!pairing) throw new HttpError(401, "invalid_or_expired_code");

  const token = randomToken(32);
  const signingKey = randomToken(32);
  const [agent] = await db
    .insert(agents)
    .values({
      userId: pairing.userId,
      name,
      platform,
      tokenHash: await sha256Hex(token),
      signingKey,
      version,
    })
    .returning();

  await db.update(pairingCodes).set({ usedAt: new Date() }).where(eq(pairingCodes.id, pairing.id));
  await logEvent(db, {
    userId: pairing.userId,
    agentId: agent!.id,
    kind: "agent.paired",
    message: `Paired device ${name} (${platform})`,
  });

  // The only time the raw token leaves the server.
  return { agentId: agent!.id, token, signingKey, serverTime: new Date().toISOString() };
});
