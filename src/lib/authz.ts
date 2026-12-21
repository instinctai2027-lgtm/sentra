import { hmacHex, randomToken } from "./crypto";

/** Must match agent/study_lockdown/authz.py canonical(). */
export function canonical(payload: {
  sessionId: string;
  kind: string;
  nonce: string;
  expiresAt: string;
}): string {
  return JSON.stringify([payload.sessionId, payload.kind, payload.nonce, payload.expiresAt]);
}

export type ExitAuthorization = {
  sessionId: string;
  kind: "achievement" | "emergency" | "scheduled";
  nonce: string;
  expiresAt: string;
  signature: string;
};

/**
 * Issues a short-lived, single-use exit authorization that the local agent
 * verifies with the signing key it received at pairing time.
 */
export async function issueAuthorization(
  signingKey: string,
  sessionId: string,
  kind: ExitAuthorization["kind"],
  ttlSeconds = 120,
): Promise<ExitAuthorization> {
  const payload = {
    sessionId,
    kind,
    nonce: randomToken(16),
    expiresAt: new Date(Date.now() + ttlSeconds * 1000).toISOString(),
  };
  const signature = await hmacHex(signingKey, canonical(payload));
  return { ...payload, signature };
}
