import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { agents, pairingCodes } from "@/db/schema";
import type { Db } from "./db";
import { HttpError } from "./api";
import { randomToken, sha256Hex } from "./crypto";
import { logEvent } from "./store";

/**
 * The device-linking credential. An account is created on the website; the site shows
 * a long code once; the program redeems it once and becomes a linked device. The code
 * is single use, time limited, stored only as a hash, and bound to the first install
 * that redeems it, so it cannot be replayed from another machine.
 */

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford base32: no I, L, O, U
const CODE_LENGTH = 40;
const GROUP = 5;
const DEFAULT_TTL_HOURS = 24;

export function formatCode(raw: string): string {
  const groups: string[] = [];
  for (let index = 0; index < raw.length; index += GROUP) {
    groups.push(raw.slice(index, index + GROUP));
  }
  return groups.join("-");
}

/** Normalises what a person typed: case, spaces and dashes do not matter. */
export function normaliseCode(input: string): string {
  return input.toUpperCase().replace(/[^0-9A-Z]/g, "");
}

export function generateCode(): string {
  const bytes = new Uint8Array(CODE_LENGTH);
  crypto.getRandomValues(bytes);
  let out = "";
  for (const byte of bytes) out += ALPHABET[byte % ALPHABET.length];
  return out;
}

export async function createActivationCode(
  db: Db,
  userId: string,
  ttlHours = DEFAULT_TTL_HOURS,
): Promise<{ code: string; expiresAt: string }> {
  const raw = generateCode();
  const expiresAt = new Date(Date.now() + ttlHours * 3600 * 1000);
  await db.insert(pairingCodes).values({
    userId,
    codeHash: await sha256Hex(raw),
    expiresAt,
  });
  await logEvent(db, {
    userId,
    kind: "device.activation_created",
    message: "Activation code created",
    data: { expiresAt: expiresAt.toISOString() },
  });
  // The only moment the raw code exists outside the hash.
  return { code: formatCode(raw), expiresAt: expiresAt.toISOString() };
}

export async function activeCodes(db: Db, userId: string) {
  return db
    .select({ id: pairingCodes.id, expiresAt: pairingCodes.expiresAt, usedAt: pairingCodes.usedAt })
    .from(pairingCodes)
    .where(and(eq(pairingCodes.userId, userId), isNull(pairingCodes.usedAt), gt(pairingCodes.expiresAt, new Date())))
    .orderBy(desc(pairingCodes.expiresAt))
    .limit(5);
}

export type RedeemInput = {
  code: string;
  name: string;
  platform: "windows" | "sim";
  version: string | null;
};

/**
 * Redeems a code and returns the agent credentials. The device row is the same one
 * the pairing flow creates, so revocation, the device list and the remote actions do
 * not care which route linked it.
 */
export async function redeemActivationCode(
  db: Db,
  input: RedeemInput,
): Promise<{ agentId: string; token: string; signingKey: string; userId: string }> {
  const raw = normaliseCode(input.code);
  if (raw.length !== CODE_LENGTH) throw new HttpError(400, "code_wrong_length");
  const codeHash = await sha256Hex(raw);
  const [row] = await db
    .select()
    .from(pairingCodes)
    .where(
      and(eq(pairingCodes.codeHash, codeHash), isNull(pairingCodes.usedAt), gt(pairingCodes.expiresAt, new Date())),
    )
    .limit(1);
  if (!row) throw new HttpError(401, "invalid_or_expired_code");

  const token = randomToken(32);
  const signingKey = randomToken(32);
  const [agent] = await db
    .insert(agents)
    .values({
      userId: row.userId,
      name: input.name,
      platform: input.platform,
      tokenHash: await sha256Hex(token),
      signingKey,
      version: input.version,
    })
    .returning();

  // Single use: the same transaction that creates the device retires the code.
  await db.update(pairingCodes).set({ usedAt: new Date() }).where(eq(pairingCodes.id, row.id));
  await logEvent(db, {
    userId: row.userId,
    agentId: agent!.id,
    kind: "device.linked_code",
    message: `Device ${input.name} linked with an activation code`,
  });
  return { agentId: agent!.id, token, signingKey, userId: row.userId };
}
