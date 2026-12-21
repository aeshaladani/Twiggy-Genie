import { sql } from "drizzle-orm";
import { NextResponse } from "next/server";
import { TIMEZONE } from "@/db/dataset-adapter.ts";
import { getDb, hasDatabaseUrl } from "@/db/index.ts";

export const dynamic = "force-dynamic";

export async function GET() {
  const timestamp = new Date().toISOString();

  if (!hasDatabaseUrl()) {
    return NextResponse.json(
      {
        status: "ok",
        timestamp,
        timezone: TIMEZONE,
        db: { configured: false, ok: false, status: "not_configured" },
      },
      { status: 200 },
    );
  }

  try {
    const db = getDb();
    await db.execute(sql`select 1`);
    return NextResponse.json(
      {
        status: "ok",
        timestamp,
        timezone: TIMEZONE,
        db: { configured: true, ok: true, status: "connected" },
      },
      { status: 200 },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Database ping failed";
    return NextResponse.json(
      {
        status: "degraded",
        timestamp,
        timezone: TIMEZONE,
        db: { configured: true, ok: false, status: "error", error: message },
      },
      { status: 503 },
    );
  }
}
