import { neon } from "@neondatabase/serverless";
import { drizzle, type NeonHttpDatabase } from "drizzle-orm/neon-http";
import * as schema from "./schema.ts";

export type Db = NeonHttpDatabase<typeof schema>;

let cachedDb: Db | null = null;
let cachedUrl: string | null = null;

export function hasDatabaseUrl(): boolean {
  return Boolean(process.env.DATABASE_URL?.trim());
}

/**
 * Returns a lazily initialized Drizzle client backed by Neon HTTP.
 * Throws only when called without DATABASE_URL configured.
 */
export function getDb(): Db {
  const url = process.env.DATABASE_URL?.trim();
  if (!url) {
    throw new Error("DATABASE_URL is not configured");
  }
  if (!cachedDb || cachedUrl !== url) {
    const client = neon(url);
    cachedDb = drizzle(client, { schema });
    cachedUrl = url;
  }
  return cachedDb;
}

export * from "./schema.ts";
