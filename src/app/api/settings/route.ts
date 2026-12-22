import { assertSameOrigin, HttpError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { hashPassword } from "@/lib/crypto";
import { getDb } from "@/lib/db";
import { getSettings, logEvent, pushAdblockSetting, refreshActiveConfig, saveSettings } from "@/lib/store";
import { parseIntInRange, parseString } from "@/lib/validation";
import type { UserSettings } from "@/lib/types";
import { isGrade, isValidTrack } from "@/lib/grades";

export const runtime = "nodejs";

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const db = await getDb();
  const user = await requireUser(db);
  const body = await readJson(req);
  const patch: Partial<UserSettings> = {};

  if (body.defaultSessionMinutes !== undefined) {
    patch.defaultSessionMinutes = parseIntInRange(body.defaultSessionMinutes, 5, 480, "defaultSessionMinutes");
  }
  if (body.minSessionMinutes !== undefined) {
    patch.minSessionMinutes = parseIntInRange(body.minSessionMinutes, 0, 240, "minSessionMinutes");
  }
  if (body.emergencyAutoEndMinutes !== undefined) {
    patch.emergencyAutoEndMinutes = parseIntInRange(body.emergencyAutoEndMinutes, 15, 720, "emergencyAutoEndMinutes");
  }
  for (const key of ["enforceApps", "blockQuic", "blockDoh", "allowSystemApps", "adBlockEnabled"] as const) {
    if (typeof body[key] === "boolean") patch[key] = body[key] as boolean;
  }
  if (typeof body.recoveryNote === "string") patch.recoveryNote = body.recoveryNote.slice(0, 500);
  if (body.grade !== undefined) {
    if (!isGrade(body.grade)) throw new HttpError(400, "invalid_grade");
    patch.grade = body.grade;
  }
  if (body.track !== undefined) {
    const gradeId = patch.grade ?? (await getSettings(db, user.id)).grade;
    if (!isValidTrack(gradeId, body.track)) throw new HttpError(400, "invalid_track");
    patch.track = String(body.track);
  }
  if (typeof body.stopPassphrase === "string" && body.stopPassphrase.length > 0) {
    patch.stopPassphraseHash = await hashPassword(parseString(body.stopPassphrase, "stopPassphrase", 200));
  }
  if (body.clearStopPassphrase === true) patch.stopPassphraseHash = null;

  const next = await saveSettings(db, user.id, patch);
  let adblockPushed = 0;
  if (patch.adBlockEnabled !== undefined) {
    adblockPushed = await pushAdblockSetting(db, user.id, patch.adBlockEnabled);
  }
  const pushed = await refreshActiveConfig(db, user.id);
  await logEvent(db, {
    userId: user.id,
    kind: "settings.updated",
    message: `Settings updated: ${Object.keys(patch).join(", ") || "none"}`,
  });
  return {
    settings: { ...next, stopPassphraseHash: next.stopPassphraseHash ? "set" : null },
    pushedLive: pushed,
    adblockPushedTo: adblockPushed,
  };
});

export const GET = route(async () => {
  const db = await getDb();
  const user = await requireUser(db);
  const current = await getSettings(db, user.id);
  return { settings: { ...current, stopPassphraseHash: current.stopPassphraseHash ? "set" : null } };
});
