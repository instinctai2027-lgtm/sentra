import { cookies } from "next/headers";
import { assertSameOrigin, readJson, route } from "@/lib/api";

export const runtime = "nodejs";

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const body = await readJson(req);
  const lang = body.lang === "en" ? "en" : "ar";
  const jar = await cookies();
  jar.set("sl_lang", lang, { path: "/", sameSite: "lax", maxAge: 60 * 60 * 24 * 365 });
  return { lang };
});
