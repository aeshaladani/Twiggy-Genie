import { NextResponse } from "next/server";
import { getDb } from "@/db/index.ts";
import { createDrizzleAuthStore, getProfile, updateProfile } from "@/domain/auth.ts";
import { handleApiError, requireAuth } from "../_lib/auth.ts";

export async function GET(request: Request) {
  try {
    const store = createDrizzleAuthStore(getDb());
    const auth = await requireAuth(request, store);
    const profile = await getProfile(store, auth.userId);
    return NextResponse.json({ profile }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}

export async function PATCH(request: Request) {
  try {
    const store = createDrizzleAuthStore(getDb());
    const auth = await requireAuth(request, store);
    const body: unknown = await request.json();
    const profile = await updateProfile(store, auth.userId, body);
    return NextResponse.json({ profile }, { status: 200 });
  } catch (error) {
    return handleApiError(error);
  }
}
