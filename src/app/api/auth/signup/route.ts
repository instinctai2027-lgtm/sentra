import { eq } from "drizzle-orm";
import { users } from "@/db/schema";
import { assertSameOrigin, clientIp, HttpError, rateLimit, readJson, route } from "@/lib/api";
import { createAuthSession } from "@/lib/auth";
import { hashPassword } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { createActivationCode } from "@/lib/activation";
import { ensurePlatformSeeds, seedUserDefaults } from "@/lib/seed";
import { logEvent } from "@/lib/store";
import { parseString } from "@/lib/validation";
import { isGrade, isValidTrack } from "@/lib/grades";
import { saveSettings } from "@/lib/store";

export const runtime = "nodejs";

const EMAIL_RE = /^[^@\s]+@[^@\s.]+\.[^@\s]+$/;

/**
 * Signing up on the website, which is where an account has to come from: the program
 * does not work without one. The first activation code is created here and shown once,
 * so the next screen he sees can be the code he types into the installer.
 */
export const POST = route(async (req) => {
  assertSameOrigin(req);
  rateLimit(`signup:${clientIp(req)}`, 5, 60 * 60_000);
  const db = await getDb();
  const body = await readJson(req);
  const email = parseString(body.email, "email", 200).toLowerCase();
  const password = parseString(body.password, "password", 200);
  if (!EMAIL_RE.test(email)) throw new HttpError(400, "invalid_email");
  if (password.length < 8) throw new HttpError(400, "password_too_short");
  // The school year is required, and only a value from the list is accepted.
  if (!isGrade(body.grade)) throw new HttpError(400, "invalid_grade");
  // The second question is required when the year has one, and must come from its list.
  if (!isValidTrack(body.grade, body.track)) throw new HttpError(400, "invalid_track");

  const [existing] = await db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
  if (existing) throw new HttpError(409, "email_taken");

  const [user] = await db
    .insert(users)
    .values({ email, passwordHash: await hashPassword(password) })
    .returning();
  await seedUserDefaults(db, user!.id);
  await saveSettings(db, user!.id, {
    grade: body.grade as string,
    track: typeof body.track === "string" ? body.track : "",
  });
  await ensurePlatformSeeds(db, user!.id);
  await createAuthSession(db, user!.id, req.headers.get("user-agent"));
  const activation = await createActivationCode(db, user!.id);
  await logEvent(db, {
    userId: user!.id,
    kind: "auth.signup_web",
    message: `Account created for ${email}`,
  });
  return { ok: true, email, activationCode: activation.code, expiresAt: activation.expiresAt };
});
