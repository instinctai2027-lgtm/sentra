import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";

/**
 * The student's provider key, encrypted before it reaches the database.
 *
 * The key is his, it is spent on his own questions, and it must never come back out of
 * the API. AES-256-GCM with a random IV per record: the ciphertext is useless without
 * SENTRA_AI_SECRET, which lives only in the deployment's environment.
 *
 * If that secret is missing the deployment cannot store keys at all, and saying so is
 * better than writing a key in clear text to a database.
 */

const VERSION = "v1";

export class AiSecretMissing extends Error {
  constructor() {
    super("ai_secret_not_configured");
  }
}

function secret(): Buffer {
  const value = process.env.SENTRA_AI_SECRET;
  if (!value || value.length < 32) throw new AiSecretMissing();
  // A fixed salt is fine here: the secret is already long and random, and the salt only
  // has to separate this key derivation from any other use of the same secret.
  return scryptSync(value, "sentra-ai-key", 32);
}

export function encryptKey(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", secret(), iv);
  const encrypted = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [VERSION, iv.toString("base64"), tag.toString("base64"), encrypted.toString("base64")].join(":");
}

export function decryptKey(payload: string): string {
  const [version, iv, tag, body] = String(payload || "").split(":");
  if (version !== VERSION || !iv || !tag || !body) throw new Error("bad_ciphertext");
  const decipher = createDecipheriv("aes-256-gcm", secret(), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(body, "base64")), decipher.final()]).toString("utf8");
}

/** Last four characters, so the screen can say which key is stored. */
export function keyHint(plain: string): string {
  return plain.length >= 8 ? `…${plain.slice(-4)}` : "";
}
