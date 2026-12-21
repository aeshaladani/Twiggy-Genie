import { NextResponse } from "next/server";
import { getDb } from "@/db/index.ts";
import { createDrizzleAuthStore, createEvalToken } from "@/domain/auth.ts";
import { handleApiError } from "../../_lib/auth.ts";

export async function POST(request: Request) {
  try {
    const body: unknown = await request.json();
    const result = await createEvalToken(createDrizzleAuthStore(getDb()), body);
    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    return handleApiError(error);
  }
}
