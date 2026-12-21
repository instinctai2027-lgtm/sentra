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

export async function applyDdl(db: Db): Promise<void> {
  for (const statement of DDL_STATEMENTS) {
    try {
      await db.execute(sql.raw(statement));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/already exists/i.test(message)) throw error;
    }
  }
}
