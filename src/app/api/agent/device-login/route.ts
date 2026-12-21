import { eq } from "drizzle-orm";
import { agents, users } from "@/db/schema";
import { clientIp, HttpError, rateLimit, readJson, route } from "@/lib/api";
import { getDb } from "@/lib/db";
import { randomToken, sha256Hex, verifyPassword } from "@/lib/crypto";
import { logEvent } from "@/lib/store";
import { parseString } from "@/lib/validation";

export const runtime = "nodejs";

/**
 * Signing in from the program, the second way to link a device. The password is
 * verified once and never stored; what the program keeps is the agent token. Wrong
 * credentials are rate limited per IP and per account, server side, and the answer
 * never says which of the two was wrong.
 */
export const POST = route(async (req) => {
  const ip = clientIp(req);
  rateLimit(`device-login-ip:${ip}`, 10, 15 * 60_000);
  const db = await getDb();
  const body = await readJson(req);
  const email = parseString(body.email, "email", 200).toLowerCase();
  const password = parseString(body.password, "password", 200);
  const name = parseString(body.name, "name", 64);
  rateLimit(`device-login-account:${email}`, 5, 15 * 60_000);

  const [user] = await db.select().from(users).where(eq(users.email, email)).limit(1);
  if (!user || !(await verifyPassword(password, user.passwordHash))) {
    throw new HttpError(401, "invalid_credentials");
  }

  const token = randomToken(32);
  const signingKey = randomToken(32);
  const [agent] = await db
    .insert(agents)
    .values({
      userId: user.id,
      name,
      platform: body.platform === "sim" ? "sim" : "windows",
      tokenHash: await sha256Hex(token),
      signingKey,
      version: typeof body.version === "string" ? body.version.slice(0, 32) : null,
    })
    .returning();

  await logEvent(db, {
    userId: user.id,
    agentId: agent!.id,
    kind: "device.linked_signin",
    message: `Device ${name} linked by signing in from the program`,
  });
  return { agentId: agent!.id, token, signingKey, account: email, serverTime: new Date().toISOString() };
});
