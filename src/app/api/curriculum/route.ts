import { route } from "@/lib/api";
import { requireUser } from "@/lib/auth";
import { getDb } from "@/lib/db";
import { listCurriculum } from "@/lib/curriculum";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async () => {
  const db = await getDb();
  const user = await requireUser(db);
  return listCurriculum(db, user.id);
});
