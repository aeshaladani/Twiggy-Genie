import { NextResponse } from "next/server";
import { getDb } from "@/db/index.ts";
import { createDrizzleAuthStore, logout } from "@/domain/auth.ts";
import { SESSION_COOKIE_NAME, extractToken, handleApiError } from "../../_lib/auth.ts";

export async function POST(request: Request) {
  try {
    const token = extractToken(request);
    if (token) {
      await logout(createDrizzleAuthStore(getDb()), token);
    }
    const response = NextResponse.json({ ok: true }, { status: 200 });
    response.cookies.set(SESSION_COOKIE_NAME, "", {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: 0,
    });
    return response;
  } catch (error) {
    return handleApiError(error);
  }
}
