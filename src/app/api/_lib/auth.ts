import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { getDb } from "@/db/index.ts";
import {
  type AuthContext,
  type AuthStore,
  authenticateToken,
  createDrizzleAuthStore,
} from "@/domain/auth.ts";
import { DomainError, UnauthorizedError } from "@/domain/errors.ts";

export const SESSION_COOKIE_NAME = "twiggy_session";

function parseCookie(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

export function extractToken(request: Request): string | null {
  const authHeader = request.headers.get("authorization");
  if (authHeader) {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match?.[1]) return match[1].trim();
  }
  return parseCookie(request.headers.get("cookie"), SESSION_COOKIE_NAME);
}

export async function requireAuth(
  request: Request,
  store: AuthStore = createDrizzleAuthStore(getDb()),
): Promise<AuthContext> {
  const token = extractToken(request);
  if (!token) {
    throw new UnauthorizedError("Missing authentication token");
  }
  return authenticateToken(store, token);
}

export function handleApiError(error: unknown) {
  if (error instanceof ZodError) {
    return NextResponse.json(
      {
        error: "Validation failed",
        code: "VALIDATION_ERROR",
        issues: error.issues.map((i) => ({
          path: i.path.join("."),
          message: i.message,
        })),
      },
      { status: 400 },
    );
  }
  if (error instanceof DomainError) {
    return NextResponse.json(
      { error: error.message, code: error.code },
      { status: error.status },
    );
  }
  const message = error instanceof Error ? error.message : "Internal server error";
  return NextResponse.json(
    { error: message, code: "INTERNAL_ERROR" },
    { status: 500 },
  );
}
