import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { extractToken, requireAuth } from "@/app/api/_lib/auth.ts";
import {
  type AuthSessionRecord,
  type AuthStore,
  type UserProfileRecord,
  type UserRecord,
  authenticateToken,
  createEvalToken,
  getProfile,
  hashToken,
  login,
  logout,
  signup,
  updateProfile,
} from "@/domain/auth.ts";
import { ConflictError, UnauthorizedError } from "@/domain/errors.ts";

function createInMemoryAuthStore(): AuthStore & {
  users: Map<string, UserRecord>;
  profiles: Map<string, UserProfileRecord>;
  sessions: Map<string, AuthSessionRecord>;
} {
  const users = new Map<string, UserRecord>();
  const profiles = new Map<string, UserProfileRecord>();
  const sessions = new Map<string, AuthSessionRecord>();

  return {
    users,
    profiles,
    sessions,
    async findUserByEmail(email) {
      for (const u of users.values()) {
        if (u.email === email) return u;
      }
      return null;
    },
    async createUserWithProfile(input) {
      const id = randomUUID();
      const now = new Date();
      const user: UserRecord = {
        id,
        email: input.email,
        passwordHash: input.passwordHash,
        name: input.name,
        isEvalUser: input.isEvalUser,
        createdAt: now,
      };
      const profile: UserProfileRecord = {
        userId: id,
        ...input.profile,
        updatedAt: now,
      };
      users.set(id, user);
      profiles.set(id, profile);
      return { user, profile };
    },
    async createSession(input) {
      const session: AuthSessionRecord = {
        id: randomUUID(),
        userId: input.userId,
        tokenHash: input.tokenHash,
        kind: input.kind,
        expiresAt: input.expiresAt,
        revokedAt: null,
        createdAt: new Date(),
      };
      sessions.set(session.tokenHash, session);
      return session;
    },
    async findActiveSessionByTokenHash(tokenHash, now) {
      const s = sessions.get(tokenHash);
      if (!s || s.revokedAt !== null || s.expiresAt <= now) return null;
      return s;
    },
    async revokeSessionByTokenHash(tokenHash, revokedAt) {
      const s = sessions.get(tokenHash);
      if (!s || s.revokedAt !== null) return false;
      s.revokedAt = revokedAt;
      return true;
    },
    async getProfileByUserId(userId) {
      return profiles.get(userId) ?? null;
    },
    async updateProfileByUserId(userId, patch) {
      const existing = profiles.get(userId);
      if (!existing) return null;
      const updated: UserProfileRecord = {
        ...existing,
        ...patch,
        updatedAt: new Date(),
      };
      profiles.set(userId, updated);
      return updated;
    },
  };
}

describe("auth signup, login, and logout", () => {
  it("hashes passwords and bearer tokens, never storing plaintext", async () => {
    const store = createInMemoryAuthStore();
    const res = await signup(store, {
      email: "Asha@Example.com",
      password: "strong-password-123",
      name: "Asha",
      city: "Bengaluru",
      diet: "veg",
      allergens: ["Groundnuts", "Milk"],
    });

    expect(res.user.email).toBe("asha@example.com");
    expect(res.profile.allergens).toEqual(["peanut", "dairy"]);
    expect(res.token.length).toBeGreaterThan(20);

    const storedUser = store.users.get(res.user.id)!;
    expect(storedUser.passwordHash).not.toBe("strong-password-123");
    expect(storedUser.passwordHash.startsWith("$2")).toBe(true);

    // Plaintext token must not be a key in sessions; only its SHA-256 hash is stored
    expect(store.sessions.has(res.token)).toBe(false);
    expect(store.sessions.has(hashToken(res.token))).toBe(true);

    const loginRes = await login(store, {
      email: "asha@example.com",
      password: "strong-password-123",
    });
    expect(loginRes.user.id).toBe(res.user.id);
    expect(loginRes.token).not.toBe(res.token);

    await logout(store, loginRes.token);
    await expect(authenticateToken(store, loginRes.token)).rejects.toThrow(UnauthorizedError);
  });

  it("rejects duplicate signup and invalid login credentials", async () => {
    const store = createInMemoryAuthStore();
    await signup(store, {
      email: "raj@example.com",
      password: "password123",
      name: "Raj",
    });

    await expect(
      signup(store, {
        email: "raj@example.com",
        password: "password123",
        name: "Raj 2",
      }),
    ).rejects.toThrow(ConflictError);

    await expect(
      login(store, { email: "raj@example.com", password: "wrong-password" }),
    ).rejects.toThrow(UnauthorizedError);

    await expect(
      login(store, { email: "nobody@example.com", password: "password123" }),
    ).rejects.toThrow(UnauthorizedError);
  });
});

describe("token authentication middleware", () => {
  it("rejects missing, invalid, and expired tokens", async () => {
    const store = createInMemoryAuthStore();

    const noAuthReq = new Request("http://localhost/api/profile");
    expect(extractToken(noAuthReq)).toBeNull();
    await expect(requireAuth(noAuthReq, store)).rejects.toThrow(UnauthorizedError);

    const badReq = new Request("http://localhost/api/profile", {
      headers: { Authorization: "Bearer forged-token" },
    });
    await expect(requireAuth(badReq, store)).rejects.toThrow(UnauthorizedError);

    // Expired session
    const expiredToken = "expired-raw-token";
    await store.createSession({
      userId: randomUUID(),
      tokenHash: hashToken(expiredToken),
      kind: "bearer",
      expiresAt: new Date(Date.now() - 1000),
    });
    const expiredReq = new Request("http://localhost/api/profile", {
      headers: { Authorization: `Bearer ${expiredToken}` },
    });
    await expect(requireAuth(expiredReq, store)).rejects.toThrow(UnauthorizedError);
  });
});

describe("profile validation, eval token, and per-user isolation", () => {
  it("validates profile updates with Zod and normalizes allergens", async () => {
    const store = createInMemoryAuthStore();
    const { user } = await signup(store, {
      email: "jain@example.com",
      password: "password123",
      name: "Meera",
    });

    await expect(updateProfile(store, user.id, {})).rejects.toThrow(ZodError);
    await expect(updateProfile(store, user.id, { diet: "keto" })).rejects.toThrow(ZodError);
    await expect(updateProfile(store, user.id, { defaultBudgetPaise: -10 })).rejects.toThrow(ZodError);

    const updated = await updateProfile(store, user.id, {
      city: "Mumbai",
      address: "Ghatkopar East",
      diet: "jain",
      allergens: ["Mungfali", "kaju", "Ghee"],
      defaultBudgetPaise: 45000,
    });
    expect(updated.city).toBe("Mumbai");
    expect(updated.diet).toBe("jain");
    expect(updated.allergens).toEqual(["peanut", "tree_nut", "dairy"]);
    expect(updated.defaultBudgetPaise).toBe(45000);
  });

  it("creates a fresh eval user with rupees->paise budget and isolates users", async () => {
    const store = createInMemoryAuthStore();

    const evalA = await createEvalToken(store, {
      diet: "jain",
      allergens: ["peanuts"],
      city: "Mumbai",
      budget: 500,
    });
    const evalB = await createEvalToken(store, {
      diet: "nonveg",
      allergens: [],
      city: "Delhi",
      budget: 800,
    });

    expect(evalA.token).not.toBe(evalB.token);

    const authA = await requireAuth(
      new Request("http://localhost/api/profile", {
        headers: { Authorization: `Bearer ${evalA.token}` },
      }),
      store,
    );
    const authB = await requireAuth(
      new Request("http://localhost/api/profile", {
        headers: { Authorization: `Bearer ${evalB.token}` },
      }),
      store,
    );

    expect(authA.userId).not.toBe(authB.userId);
    expect(authA.kind).toBe("bearer");

    const profileA = await getProfile(store, authA.userId);
    expect(profileA.diet).toBe("jain");
    expect(profileA.allergens).toEqual(["peanut"]);
    expect(profileA.defaultBudgetPaise).toBe(50000);

    // Updating A's profile (even if someone passes userId in raw input) only affects A
    await updateProfile(store, authA.userId, {
      userId: authB.userId,
      city: "Pune",
    } as unknown);

    const profileAAfter = await getProfile(store, authA.userId);
    const profileBAfter = await getProfile(store, authB.userId);
    expect(profileAAfter.city).toBe("Pune");
    expect(profileBAfter.city).toBe("Delhi");
  });
});
