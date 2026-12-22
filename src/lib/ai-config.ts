import { and, eq, isNull } from "drizzle-orm";
import { agents, settings } from "@/db/schema";
import type { Db } from "./db";
import { AiSecretMissing, decryptKey, encryptKey, keyHint } from "./ai-crypto";

/**
 * Where the website's Senna gets its answers.
 *
 * Until now the site could only forward a question to a laptop agent, which meant Senna
 * was dead in a plain browser. A hosted provider removes that dependency: the student
 * pastes his own key, the server calls the provider, and the browser needs nothing
 * installed. The key is stored encrypted, per user, and never returned.
 *
 * Local stays the default. Hosted is opt-in and is his money.
 */

export type AiMode = "local" | "hosted";

export type AiStored = {
  mode: AiMode;
  baseUrl: string;
  model: string;
  keyCiphertext: string | null;
  keyHint: string;
  updatedAt: string | null;
};

export const DEFAULT_AI: AiStored = {
  mode: "local",
  baseUrl: "https://api.openai.com/v1",
  model: "",
  keyCiphertext: null,
  keyHint: "",
  updatedAt: null,
};

/** What the browser may know about the AI settings. Never the key. */
export type AiPublic = {
  mode: AiMode;
  baseUrl: string;
  model: string;
  hasKey: boolean;
  keyHint: string;
  ready: boolean;
  reason: "ok" | "no_key" | "no_model" | "no_base_url" | "server_not_configured";
};

async function rawSettings(db: Db, userId: string): Promise<Record<string, unknown>> {
  const rows = await db.select({ data: settings.data }).from(settings).where(eq(settings.userId, userId)).limit(1);
  return (rows[0]?.data ?? {}) as Record<string, unknown>;
}

export async function getAiStored(db: Db, userId: string): Promise<AiStored> {
  const data = await rawSettings(db, userId);
  const stored = (data.ai ?? {}) as Partial<AiStored>;
  return {
    mode: stored.mode === "hosted" ? "hosted" : "local",
    baseUrl: typeof stored.baseUrl === "string" && stored.baseUrl ? stored.baseUrl : DEFAULT_AI.baseUrl,
    model: typeof stored.model === "string" ? stored.model : "",
    keyCiphertext: typeof stored.keyCiphertext === "string" ? stored.keyCiphertext : null,
    keyHint: typeof stored.keyHint === "string" ? stored.keyHint : "",
    updatedAt: typeof stored.updatedAt === "string" ? stored.updatedAt : null,
  };
}

export async function saveAiStored(db: Db, userId: string, next: AiStored): Promise<void> {
  const data = await rawSettings(db, userId);
  const merged = { ...data, ai: { ...next, updatedAt: new Date().toISOString() } };
  await db
    .insert(settings)
    .values({ userId, data: merged, updatedAt: new Date() })
    .onConflictDoUpdate({ target: settings.userId, set: { data: merged, updatedAt: new Date() } });
}

export function toPublic(stored: AiStored): AiPublic {
  const hasKey = Boolean(stored.keyCiphertext);
  let reason: AiPublic["reason"] = "ok";
  if (stored.mode === "hosted") {
    if (!hasKey) reason = "no_key";
    else if (!stored.model) reason = "no_model";
    else if (!stored.baseUrl) reason = "no_base_url";
    else if (!process.env.SENTRA_AI_SECRET) reason = "server_not_configured";
  }
  return {
    mode: stored.mode,
    baseUrl: stored.baseUrl,
    model: stored.model,
    hasKey,
    keyHint: stored.keyHint,
    ready: stored.mode === "hosted" ? reason === "ok" : true,
    reason,
  };
}

/** Applies a settings patch from the browser, encrypting a new key if one was sent. */
export async function applyAiPatch(
  db: Db,
  userId: string,
  patch: { mode?: unknown; baseUrl?: unknown; model?: unknown; apiKey?: unknown; clearKey?: unknown },
): Promise<AiStored> {
  const current = await getAiStored(db, userId);
  const next: AiStored = { ...current };

  if (patch.mode === "local" || patch.mode === "hosted") next.mode = patch.mode;
  if (typeof patch.baseUrl === "string") {
    next.baseUrl = patch.baseUrl.trim().replace(/\/+$/, "") || DEFAULT_AI.baseUrl;
  }
  if (typeof patch.model === "string") next.model = patch.model.trim().slice(0, 120);
  if (patch.clearKey === true) {
    next.keyCiphertext = null;
    next.keyHint = "";
  } else if (typeof patch.apiKey === "string" && patch.apiKey.trim()) {
    const key = patch.apiKey.trim();
    if (key.length > 400) throw new Error("key_too_long");
    next.keyCiphertext = encryptKey(key);
    next.keyHint = keyHint(key);
  }
  await saveAiStored(db, userId, next);
  return next;
}

export type HostedCall =
  | { ok: true; answer: string; model: string }
  | { ok: false; error: string; message: string; status?: number };

/** One call to the provider. Every failure is named, never turned into an answer. */
export async function callHosted(
  stored: AiStored,
  messages: { role: "system" | "user"; content: string }[],
  timeoutMs = 60_000,
): Promise<HostedCall> {
  let key: string;
  try {
    key = decryptKey(stored.keyCiphertext ?? "");
  } catch (error) {
    if (error instanceof AiSecretMissing) {
      return { ok: false, error: "server_not_configured", message: "خدمة التشفير مش مظبوطة على السيرفر." };
    }
    return { ok: false, error: "key_unreadable", message: "المفتاح المحفوظ مش مقروء. احفظه تاني." };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response: Response;
  try {
    response = await fetch(`${stored.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: stored.model, messages, stream: false }),
      signal: controller.signal,
    });
  } catch (error) {
    clearTimeout(timer);
    const aborted = error instanceof Error && error.name === "AbortError";
    return {
      ok: false,
      error: aborted ? "hosted_timeout" : "hosted_unreachable",
      message: aborted ? "المزوّد اتأخر في الرد. جرّب تاني." : "مش قادر أوصل للمزوّد.",
    };
  }
  clearTimeout(timer);

  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 300);
    if (response.status === 401 || response.status === 403) {
      return { ok: false, status: response.status, error: "hosted_key_rejected",
        message: "المزوّد رفض المفتاح. راجع المفتاح أو غيّره من الإعدادات." };
    }
    if (response.status === 429) {
      return { ok: false, status: response.status, error: "hosted_quota",
        message: "المزوّد رافض الطلب (حد استخدام أو رصيد). جرّب بعد شوية." };
    }
    return { ok: false, status: response.status, error: "hosted_error", message: detail || `HTTP ${response.status}` };
  }

  const payload = (await response.json().catch(() => ({}))) as {
    choices?: { message?: { content?: string } }[];
    model?: string;
  };
  const answer = payload.choices?.[0]?.message?.content?.trim() ?? "";
  if (!answer) {
    return { ok: false, error: "hosted_empty", message: "المزوّد رجّع رد فاضي." };
  }
  return { ok: true, answer, model: payload.model || stored.model };
}

/** True while this user has an exam open: no AI answers then, from any path. */
export async function examIsOpen(db: Db, userId: string): Promise<boolean> {
  const rows = await db
    .select({ status: agents.status })
    .from(agents)
    .where(and(eq(agents.userId, userId), isNull(agents.revokedAt)))
    .limit(1);
  const status = rows[0]?.status as { mode?: string } | null;
  return status?.mode === "EXAM_MODE";
}
