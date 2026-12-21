import { createHash, randomBytes, randomUUID } from "node:crypto";
import bcrypt from "bcryptjs";
import { and, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";
import { type Db, authSessions, userProfiles, users } from "@/db/index.ts";
import { normalizeAllergens } from "./allergens.ts";
import { ConflictError, NotFoundError, UnauthorizedError } from "./errors.ts";

export const PROFILE_DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type ProfileDiet = (typeof PROFILE_DIETS)[number];
export type SessionKind = "session" | "bearer";

const BCRYPT_ROUNDS = 10;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_BUDGET_PAISE = 50000;

const CITY_COORDS: Record<string, { lat: number; lng: number }> = {
  bengaluru: { lat: 12.9716, lng: 77.5946 },
  bangalore: { lat: 12.9716, lng: 77.5946 },
  mumbai: { lat: 19.076, lng: 72.8777 },
  delhi: { lat: 28.6139, lng: 77.209 },
  hyderabad: { lat: 17.385, lng: 78.4867 },
  pune: { lat: 18.5204, lng: 73.8567 },
  chennai: { lat: 13.0827, lng: 80.2707 },
};

export function resolveCityCoords(city: string): { lat: number; lng: number } {
  return CITY_COORDS[city.trim().toLowerCase()] ?? { lat: 12.9716, lng: 77.5946 };
}

export const signupSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
  password: z.string().min(8).max(128),
  name: z.string().trim().min(1).max(100),
  city: z.string().trim().min(1).max(80).default("Bengaluru"),
  address: z.string().trim().max(300).default(""),
  lat: z.number().finite().min(-90).max(90).optional(),
  lng: z.number().finite().min(-180).max(180).optional(),
  diet: z.enum(PROFILE_DIETS).default("veg"),
  allergens: z.array(z.string()).default([]),
  defaultBudgetPaise: z.number().int().min(0).default(DEFAULT_BUDGET_PAISE),
});

export const loginSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
  password: z.string().min(1).max(128),
});

export const updateProfileSchema = z
  .object({
    city: z.string().trim().min(1).max(80).optional(),
    address: z.string().trim().max(300).optional(),
    lat: z.number().finite().min(-90).max(90).optional(),
    lng: z.number().finite().min(-180).max(180).optional(),
    diet: z.enum(PROFILE_DIETS).optional(),
    allergens: z.array(z.string()).optional(),
    defaultBudgetPaise: z.number().int().min(0).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: "At least one profile field must be provided",
  });

/**
 * Matches docs/BRIEF.md contract:
 * POST /api/eval/token with {"diet": "veg" | "jain" | "eggetarian" | "nonveg", "allergens": [...], "city": "...", "budget": 500}
 * Note: `budget` is in rupees per the brief and converted once to integer paise here.
 */
export const evalTokenSchema = z.object({
  diet: z.enum(PROFILE_DIETS),
  allergens: z.array(z.string()).default([]),
  city: z.string().trim().min(1).max(80),
  budget: z.number().finite().min(0),
});

export interface UserRecord {
  id: string;
  email: string;
  passwordHash: string;
  name: string;
  isEvalUser: boolean;
  createdAt: Date;
}

export interface UserProfileRecord {
  userId: string;
  city: string;
  address: string;
  lat: number;
  lng: number;
  diet: ProfileDiet;
  allergens: string[];
  defaultBudgetPaise: number;
  updatedAt: Date;
}

export interface AuthSessionRecord {
  id: string;
  userId: string;
  tokenHash: string;
  kind: SessionKind;
  expiresAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
}

export interface AuthContext {
  userId: string;
  sessionId: string;
  kind: SessionKind;
}

export interface AuthStore {
  findUserByEmail(email: string): Promise<UserRecord | null>;
  createUserWithProfile(input: {
    email: string;
    passwordHash: string;
    name: string;
    isEvalUser: boolean;
    profile: Omit<UserProfileRecord, "userId" | "updatedAt">;
  }): Promise<{ user: UserRecord; profile: UserProfileRecord }>;
  createSession(input: {
    userId: string;
    tokenHash: string;
    kind: SessionKind;
    expiresAt: Date;
  }): Promise<AuthSessionRecord>;
  findActiveSessionByTokenHash(tokenHash: string, now: Date): Promise<AuthSessionRecord | null>;
  revokeSessionByTokenHash(tokenHash: string, revokedAt: Date): Promise<boolean>;
  getProfileByUserId(userId: string): Promise<UserProfileRecord | null>;
  updateProfileByUserId(
    userId: string,
    patch: Partial<Omit<UserProfileRecord, "userId" | "updatedAt">>,
  ): Promise<UserProfileRecord | null>;
}

export function createDrizzleAuthStore(db: Db): AuthStore {
  return {
    async findUserByEmail(email) {
      const [row] = await db.select().from(users).where(eq(users.email, email)).limit(1);
      return row ?? null;
    },
    async createUserWithProfile(input) {
      const [user] = await db
        .insert(users)
        .values({
          email: input.email,
          passwordHash: input.passwordHash,
          name: input.name,
          isEvalUser: input.isEvalUser,
        })
        .returning();

      const [profile] = await db
        .insert(userProfiles)
        .values({
          userId: user.id,
          city: input.profile.city,
          address: input.profile.address,
          lat: input.profile.lat,
          lng: input.profile.lng,
          diet: input.profile.diet,
          allergens: input.profile.allergens,
          defaultBudgetPaise: input.profile.defaultBudgetPaise,
        })
        .returning();

      return { user, profile };
    },
    async createSession(input) {
      const [session] = await db
        .insert(authSessions)
        .values({
          userId: input.userId,
          tokenHash: input.tokenHash,
          kind: input.kind,
          expiresAt: input.expiresAt,
        })
        .returning();
      return session;
    },
    async findActiveSessionByTokenHash(tokenHash, now) {
      const [session] = await db
        .select()
        .from(authSessions)
        .where(
          and(
            eq(authSessions.tokenHash, tokenHash),
            isNull(authSessions.revokedAt),
            gt(authSessions.expiresAt, now),
          ),
        )
        .limit(1);
      return session ?? null;
    },
    async revokeSessionByTokenHash(tokenHash, revokedAt) {
      const updated = await db
        .update(authSessions)
        .set({ revokedAt })
        .where(and(eq(authSessions.tokenHash, tokenHash), isNull(authSessions.revokedAt)))
        .returning({ id: authSessions.id });
      return updated.length > 0;
    },
    async getProfileByUserId(userId) {
      const [profile] = await db
        .select()
        .from(userProfiles)
        .where(eq(userProfiles.userId, userId))
        .limit(1);
      return profile ?? null;
    },
    async updateProfileByUserId(userId, patch) {
      const [profile] = await db
        .update(userProfiles)
        .set({ ...patch, updatedAt: new Date() })
        .where(eq(userProfiles.userId, userId))
        .returning();
      return profile ?? null;
    },
  };
}

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

export async function verifyPassword(password: string, passwordHash: string): Promise<boolean> {
  return bcrypt.compare(password, passwordHash);
}

export function generateOpaqueToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export async function signup(store: AuthStore, rawInput: unknown) {
  const input = signupSchema.parse(rawInput);
  const existing = await store.findUserByEmail(input.email);
  if (existing) {
    throw new ConflictError("An account with this email already exists", "EMAIL_EXISTS");
  }

  const coords = resolveCityCoords(input.city);
  const passwordHash = await hashPassword(input.password);
  const { user, profile } = await store.createUserWithProfile({
    email: input.email,
    passwordHash,
    name: input.name,
    isEvalUser: false,
    profile: {
      city: input.city,
      address: input.address,
      lat: input.lat ?? coords.lat,
      lng: input.lng ?? coords.lng,
      diet: input.diet,
      allergens: normalizeAllergens(input.allergens),
      defaultBudgetPaise: input.defaultBudgetPaise,
    },
  });

  const token = generateOpaqueToken();
  await store.createSession({
    userId: user.id,
    tokenHash: hashToken(token),
    kind: "session",
    expiresAt: new Date(Date.now() + SESSION_TTL_MS),
  });

  return {
    token,
    user: { id: user.id, email: user.email, name: user.name },
    profile,
  };
}

export async function login(store: AuthStore, rawInput: unknown) {
  const input = loginSchema.parse(rawInput);
  const user = await store.findUserByEmail(input.email);
  if (!user) {
    throw new UnauthorizedError("Invalid email or password", "INVALID_CREDENTIALS");
  }

  const ok = await verifyPassword(input.password, user.passwordHash);
  if (!ok) {
    throw new UnauthorizedError("Invalid email or password", "INVALID_CREDENTIALS");
  }

  const token = generateOpaqueToken();
  await store.createSession({
    userId: user.id,
    tokenHash: hashToken(token),
    kind: "session",
    expiresAt: new Date(Date.now() + SESSION_TTL_MS),
  });

  const profile = await store.getProfileByUserId(user.id);
  return {
    token,
    user: { id: user.id, email: user.email, name: user.name },
    profile,
  };
}

export async function logout(store: AuthStore, token: string): Promise<{ ok: true }> {
  await store.revokeSessionByTokenHash(hashToken(token), new Date());
  return { ok: true };
}

export async function authenticateToken(store: AuthStore, token: string): Promise<AuthContext> {
  const trimmed = token.trim();
  if (!trimmed) {
    throw new UnauthorizedError("Missing authentication token");
  }
  const session = await store.findActiveSessionByTokenHash(hashToken(trimmed), new Date());
  if (!session) {
    throw new UnauthorizedError("Invalid or expired authentication token");
  }
  return {
    userId: session.userId,
    sessionId: session.id,
    kind: session.kind,
  };
}

export async function getProfile(store: AuthStore, userId: string): Promise<UserProfileRecord> {
  const profile = await store.getProfileByUserId(userId);
  if (!profile) {
    throw new NotFoundError("Profile not found", "PROFILE_NOT_FOUND");
  }
  return profile;
}

export async function updateProfile(
  store: AuthStore,
  userId: string,
  rawInput: unknown,
): Promise<UserProfileRecord> {
  const input = updateProfileSchema.parse(rawInput);
  const patch: Partial<Omit<UserProfileRecord, "userId" | "updatedAt">> = {};

  if (input.city !== undefined) {
    patch.city = input.city;
    if (input.lat === undefined && input.lng === undefined) {
      const coords = resolveCityCoords(input.city);
      patch.lat = coords.lat;
      patch.lng = coords.lng;
    }
  }
  if (input.address !== undefined) patch.address = input.address;
  if (input.lat !== undefined) patch.lat = input.lat;
  if (input.lng !== undefined) patch.lng = input.lng;
  if (input.diet !== undefined) patch.diet = input.diet;
  if (input.allergens !== undefined) patch.allergens = normalizeAllergens(input.allergens);
  if (input.defaultBudgetPaise !== undefined) patch.defaultBudgetPaise = input.defaultBudgetPaise;

  const updated = await store.updateProfileByUserId(userId, patch);
  if (!updated) {
    throw new NotFoundError("Profile not found", "PROFILE_NOT_FOUND");
  }
  return updated;
}

export async function createEvalToken(store: AuthStore, rawInput: unknown): Promise<{ token: string }> {
  const input = evalTokenSchema.parse(rawInput);
  const coords = resolveCityCoords(input.city);
  const suffix = randomUUID();
  const passwordHash = await hashPassword(generateOpaqueToken());

  const { user } = await store.createUserWithProfile({
    email: `eval-${suffix}@twiggy.local`,
    passwordHash,
    name: `Eval User ${suffix.slice(0, 8)}`,
    isEvalUser: true,
    profile: {
      city: input.city,
      address: `${input.city} Eval Address`,
      lat: coords.lat,
      lng: coords.lng,
      diet: input.diet,
      allergens: normalizeAllergens(input.allergens),
      defaultBudgetPaise: Math.round(input.budget * 100),
    },
  });

  const token = generateOpaqueToken();
  await store.createSession({
    userId: user.id,
    tokenHash: hashToken(token),
    kind: "bearer",
    expiresAt: new Date(Date.now() + SESSION_TTL_MS),
  });

  return { token };
}
