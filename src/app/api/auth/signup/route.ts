import { NextResponse } from "next/server";
import { getDb } from "@/db/index.ts";
import { createDrizzleAuthStore, signup } from "@/domain/auth.ts";
import { SESSION_COOKIE_NAME, handleApiError } from "../../_lib/auth.ts";

export async function POST(request: Request) {
  try {
    const body: unknown = await request.json();
    const result = await signup(createDrizzleAuthStore(getDb()), body);
    const response = NextResponse.json(result, { status: 201 });
    response.cookies.set(SESSION_COOKIE_NAME, result.token, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      maxAge: 7 * 24 * 60 * 60,
    });
    return response;
  } catch (error) {
    return handleApiError(error);
  }
}
