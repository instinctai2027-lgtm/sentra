import { eq } from "drizzle-orm";
import { users } from "@/db/schema";
import { assertSameOrigin, clientIp, HttpError, rateLimit, readJson, route } from "@/lib/api";
import { createAuthSession } from "@/lib/auth";
import { hashPassword, verifyPassword } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { ensurePlatformSeeds, seedUserDefaults } from "@/lib/seed";
import { parseString } from "@/lib/validation";

export const runtime = "nodejs";

export const POST = route(async (req) => {
  assertSameOrigin(req);
  rateLimit(`login:${clientIp(req)}`, 10, 60_000);
  const body = await readJson(req);
  const email = parseString(body.email, "email", 200).toLowerCase();
  const password = parseString(body.password, "password", 200);
  const db = await getDb();

  const found = await db.select().from(users).where(eq(users.email, email)).limit(1);
  let user = found[0];

  if (!user) {
    // One-time bootstrap: only while the instance has no users at all.
    const anyUser = await db.select({ id: users.id }).from(users).limit(1);
    const bootstrapEmail = process.env.BOOTSTRAP_EMAIL?.trim().toLowerCase();
    const bootstrapPassword = process.env.BOOTSTRAP_PASSWORD;
    if (
      anyUser.length === 0 &&
      bootstrapEmail &&
      bootstrapPassword &&
      email === bootstrapEmail &&
      password === bootstrapPassword
    ) {
      const passwordHash = await hashPassword(password);
      const [created] = await db.insert(users).values({ email, passwordHash }).returning();
      await seedUserDefaults(db, created!.id);
      user = created;
    }
  }

  if (!user) throw new HttpError(401, "invalid_credentials");
  if (!(await verifyPassword(password, user.passwordHash))) throw new HttpError(401, "invalid_credentials");

  await seedUserDefaults(db, user.id);
  await ensurePlatformSeeds(db, user.id);
  await createAuthSession(db, user.id, req.headers.get("user-agent"));
  return { ok: true };
});
