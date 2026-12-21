import { and, eq, gt } from "drizzle-orm";
import { cookies } from "next/headers";
import { authSessions, users } from "@/db/schema";
import type { Db } from "./db";
import { randomToken, safeEqual, sha256Hex } from "./crypto";
import { HttpError } from "./api";

const COOKIE_NAME = "sl_session";
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SessionUser = typeof users.$inferSelect;

export async function createAuthSession(
  db: Db,
  userId: string,
  userAgent: string | null,
): Promise<void> {
  const secret = randomToken(32);
  const tokenHash = await sha256Hex(secret);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  const [row] = await db
    .insert(authSessions)
    .values({ userId, tokenHash, userAgent, expiresAt })
    .returning({ id: authSessions.id });
  const jar = await cookies();
  jar.set(COOKIE_NAME, `${row!.id}.${secret}`, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: expiresAt,
  });
}

export async function getSessionUser(
  db: Db,
): Promise<{ user: SessionUser; sessionId: string } | null> {
  const jar = await cookies();
  const raw = jar.get(COOKIE_NAME)?.value;
  if (!raw) return null;
  const separator = raw.indexOf(".");
  if (separator < 0) return null;
  const id = raw.slice(0, separator);
  const secret = raw.slice(separator + 1);
  if (!UUID_RE.test(id) || !secret) return null;

  const rows = await db
    .select({ user: users, tokenHash: authSessions.tokenHash })
    .from(authSessions)
    .innerJoin(users, eq(users.id, authSessions.userId))
    .where(and(eq(authSessions.id, id), gt(authSessions.expiresAt, new Date())))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  if (!safeEqual(await sha256Hex(secret), row.tokenHash)) return null;
  return { user: row.user, sessionId: id };
}

export async function requireUser(db: Db): Promise<SessionUser> {
  const session = await getSessionUser(db);
  if (!session) throw new HttpError(401, "not_authenticated");
  return session.user;
}

export async function destroyAuthSession(db: Db): Promise<void> {
  const jar = await cookies();
  const raw = jar.get(COOKIE_NAME)?.value;
  if (raw) {
    const id = raw.split(".")[0]!;
    if (UUID_RE.test(id)) await db.delete(authSessions).where(eq(authSessions.id, id));
  }
  jar.delete(COOKIE_NAME);
}

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}
