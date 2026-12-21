import { sql } from "drizzle-orm";
import type { PgDatabase } from "drizzle-orm/pg-core";
import * as schema from "@/db/schema";
import { DDL_STATEMENTS } from "@/db/ddl";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Db = PgDatabase<any, typeof schema>;

let ready: Promise<Db> | null = null;

export function getDb(): Promise<Db> {
  if (!ready) ready = createDb();
  return ready;
}

async function createDb(): Promise<Db> {
  const url = process.env.DATABASE_URL?.trim();
  let db: Db;
  if (url) {
    const { neon } = await import("@neondatabase/serverless");
    const { drizzle } = await import("drizzle-orm/neon-http");
    db = drizzle(neon(url), { schema }) as unknown as Db;
  } else if (process.env.VERCEL) {
    throw new Error("DATABASE_URL is required on Vercel; the local PGlite fallback is disabled there.");
  } else {
    const { PGlite } = await import("@electric-sql/pglite");
    const { drizzle } = await import("drizzle-orm/pglite");
    const client = new PGlite(process.env.PGLITE_DIR ?? "./.pglite-data");
    db = drizzle(client, { schema }) as unknown as Db;
  }
  await applyDdl(db);
  return db;
}

/**
 * The schema is applied once per database, not once per cold start. The gate is a
 * single row: on a warm database this is one round trip instead of forty-eight, and
 * that round trip was most of the first-hit delay on a serverless function.
 */
const DDL_VERSION = "2026-12-21.2";

async function ddlAlreadyApplied(db: Db): Promise<boolean> {
  try {
    await db.execute(sql.raw("create table if not exists schema_meta (k text primary key, v text not null)"));
    const result = await db.execute(sql.raw(`select v from schema_meta where k = 'ddl_version'`));
    const rows = (result as unknown as { rows?: { v?: string }[] }).rows ?? [];
    return rows[0]?.v === DDL_VERSION;
  } catch {
    return false;
  }
}

export async function applyDdl(db: Db): Promise<void> {
  if (await ddlAlreadyApplied(db)) return;
  for (const statement of DDL_STATEMENTS) {
    try {
      await db.execute(sql.raw(statement));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists/i.test(message)) throw error;
    }
  }
  await db.execute(
    sql.raw(`insert into schema_meta (k, v) values ('ddl_version', '${DDL_VERSION}')
             on conflict (k) do update set v = excluded.v`),
  );
}
