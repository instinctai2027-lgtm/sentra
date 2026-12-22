import { assertSameOrigin, route } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { callHosted, getAiStored, toPublic } from "@/lib/ai-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** One real call, so a wrong key is caught in settings instead of mid-question. */
export const POST = route(async (req) => {
  assertSameOrigin(req);
  const db = await getDb();
  const user = await requireUser(db);
  const stored = await getAiStored(db, user.id);
  const publicView = toPublic(stored);
  if (stored.mode !== "hosted") {
    return { ok: false, reason: "local_mode", message: "المصدر الحالي هو المحلي." };
  }
  if (!publicView.ready) {
    return { ok: false, reason: publicView.reason, message: "الإعدادات ناقصة." };
  }
  const result = await callHosted(stored, [
    { role: "system", content: "Answer with one short word." },
    { role: "user", content: "قل: تمام" },
  ], 30_000);
  if (!result.ok) return { ok: false, reason: result.error, message: result.message };
  return { ok: true, model: result.model, sample: result.answer.slice(0, 120) };
});
