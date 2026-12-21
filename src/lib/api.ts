import { NextResponse } from "next/server";

export class HttpError extends Error {
  status: number;
  details?: unknown;
  constructor(status: number, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export function jsonOk<T>(data: T, init?: ResponseInit): NextResponse {
  return NextResponse.json(data as object, {
    ...init,
    headers: { "cache-control": "no-store", ...(init?.headers ?? {}) },
  });
}

export function jsonError(error: unknown): NextResponse {
  if (error instanceof HttpError) {
    return NextResponse.json(
      { error: error.message, details: error.details ?? null },
      { status: error.status, headers: { "cache-control": "no-store" } },
    );
  }
  console.error("[api] unhandled", error);
  return NextResponse.json(
    { error: "internal_error" },
    { status: 500, headers: { "cache-control": "no-store" } },
  );
}

export function route<T>(handler: (req: Request) => Promise<T>) {
  return async (req: Request): Promise<NextResponse> => {
    try {
      const result = await handler(req);
      if (result instanceof NextResponse) return result;
      return jsonOk(result);
    } catch (error) {
      return jsonError(error);
    }
  };
}

// A curriculum outline with page text runs past 64 KB; imports are authenticated,
// same-origin and validated unit by unit, so the ceiling is generous but finite.
const MAX_BODY_BYTES = 512 * 1024;

export async function readJson(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (text.length > MAX_BODY_BYTES) throw new HttpError(413, "body_too_large");
  if (!text) return {};
  try {
    const parsed = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new HttpError(400, "body_must_be_object");
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, "invalid_json");
  }
}

/**
 * CSRF guard for cookie-authenticated mutations: a cross-site form cannot set a
 * custom header, and browsers always send Origin on fetch POSTs.
 */
export function assertSameOrigin(req: Request): void {
  const marker = req.headers.get("x-requested-with");
  if (marker === "study-lockdown") return;
  const origin = req.headers.get("origin");
  const host = req.headers.get("host");
  if (origin && host) {
    try {
      if (new URL(origin).host === host) return;
    } catch {
      /* fall through */
    }
  }
  throw new HttpError(403, "csrf_check_failed");
}

type Bucket = { count: number; resetAt: number };
const buckets = new Map<string, Bucket>();

/** Best-effort per-instance limiter; documented as such in docs/SECURITY.md. */
export function rateLimit(key: string, limit: number, windowMs: number): void {
  const now = Date.now();
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return;
  }
  bucket.count += 1;
  if (bucket.count > limit) throw new HttpError(429, "rate_limited");
}

export function clientIp(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]!.trim();
  return req.headers.get("x-real-ip") ?? "unknown";
}
