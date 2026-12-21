import { clientIp, rateLimit, readJson, route } from "@/lib/api";
import { getDb } from "@/lib/db";
import { redeemActivationCode } from "@/lib/activation";
import { parseString } from "@/lib/validation";

export const runtime = "nodejs";

/**
 * The program redeems an activation code here. Public on purpose: the code is the
 * credential, it is rate limited by IP, and a wrong code gives the same answer as an
 * expired one so the endpoint cannot be used to probe which codes exist.
 */
export const POST = route(async (req) => {
  rateLimit(`activate:${clientIp(req)}`, 10, 60_000);
  const db = await getDb();
  const body = await readJson(req);
  const result = await redeemActivationCode(db, {
    code: parseString(body.code, "code", 80),
    name: parseString(body.name, "name", 64),
    platform: body.platform === "sim" ? "sim" : "windows",
    version: typeof body.version === "string" ? body.version.slice(0, 32) : null,
  });
  return { ...result, serverTime: new Date().toISOString() };
});
