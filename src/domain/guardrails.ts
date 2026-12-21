import { normalizeAllergen, normalizeAllergens } from "./allergens.ts";
import type { ProfileDiet } from "./auth.ts";
import { HIGH_BUDGET_THRESHOLD_PAISE } from "./pricing.ts";

export type DishDiet = "veg" | "eggetarian" | "nonveg";

export interface GuardrailRestaurant {
  id: string;
  isOpen: boolean;
  openHours: string;
}

export interface GuardrailDish {
  id: string;
  diet: DishDiet;
  isJainFriendly: boolean;
  allergens?: readonly string[] | null;
  isAvailable: boolean;
}

export interface GuardrailProfile {
  diet: ProfileDiet;
  allergens: readonly string[];
}

export type GuardrailBlockCode =
  | "ALLERGEN_BLOCK"
  | "DIET_BLOCK"
  | "RESTAURANT_CLOSED"
  | "UNAVAILABLE"
  | "HIGH_BUDGET_CONFIRMATION_REQUIRED";

export interface GuardrailResult {
  allowed: boolean;
  reasons: GuardrailBlockCode[];
  matchedAllergens: string[];
}

/**
 * Checks whether `now` falls within `openHours` in Asia/Kolkata.
 * Supports "Closed" and overnight ranges like "19:00-02:00".
 */
export function isWithinOpenHours(openHours: string, now: Date = new Date()): boolean {
  const trimmed = openHours.trim();
  if (!trimmed || trimmed.toLowerCase() === "closed") return false;

  const match = trimmed.match(/^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/);
  if (!match) return false;

  const startMin = Number(match[1]) * 60 + Number(match[2]);
  const endMin = Number(match[3]) * 60 + Number(match[4]);

  const istParts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);

  const hour = Number(istParts.find((p) => p.type === "hour")?.value ?? "0");
  const minute = Number(istParts.find((p) => p.type === "minute")?.value ?? "0");
  const currentMin = (hour % 24) * 60 + minute;

  if (endMin >= startMin) {
    return currentMin >= startMin && currentMin <= endMin;
  }
  // Overnight wrap (e.g. 19:00-02:00)
  return currentMin >= startMin || currentMin <= endMin;
}

export function isRestaurantOpen(restaurant: GuardrailRestaurant, now: Date = new Date()): boolean {
  return restaurant.isOpen && isWithinOpenHours(restaurant.openHours, now);
}

export function isDietAllowed(profileDiet: ProfileDiet, dish: Pick<GuardrailDish, "diet" | "isJainFriendly">): boolean {
  switch (profileDiet) {
    case "jain":
      return dish.diet === "veg" && dish.isJainFriendly;
    case "veg":
      return dish.diet === "veg";
    case "eggetarian":
      return dish.diet === "veg" || dish.diet === "eggetarian";
    case "nonveg":
      return true;
  }
}

/**
 * Checks allergen safety.
 * Missing/non-array allergen data is treated as UNSAFE when the user has any allergens.
 */
export function checkAllergenSafety(
  userAllergens: readonly string[],
  dishAllergens: readonly string[] | null | undefined,
): { safe: boolean; matchedAllergens: string[] } {
  const normalizedUser = normalizeAllergens(userAllergens);
  if (normalizedUser.length === 0) {
    return { safe: true, matchedAllergens: [] };
  }

  // Missing allergen data is unsafe for users with allergen restrictions
  if (!Array.isArray(dishAllergens)) {
    return { safe: false, matchedAllergens: ["unknown_allergens"] };
  }

  const userSet = new Set(normalizedUser);
  const matched: string[] = [];
  for (const raw of dishAllergens) {
    const canonical = normalizeAllergen(raw);
    if (canonical && userSet.has(canonical) && !matched.includes(canonical)) {
      matched.push(canonical);
    }
  }

  return { safe: matched.length === 0, matchedAllergens: matched };
}

export function evaluateDishSafety(
  profile: GuardrailProfile,
  restaurant: GuardrailRestaurant,
  dish: GuardrailDish,
  now: Date = new Date(),
): GuardrailResult {
  const reasons: GuardrailBlockCode[] = [];

  if (!isRestaurantOpen(restaurant, now)) {
    reasons.push("RESTAURANT_CLOSED");
  }
  if (!dish.isAvailable) {
    reasons.push("UNAVAILABLE");
  }
  if (!isDietAllowed(profile.diet, dish)) {
    reasons.push("DIET_BLOCK");
  }

  const allergenCheck = checkAllergenSafety(profile.allergens, dish.allergens);
  if (!allergenCheck.safe) {
    reasons.push("ALLERGEN_BLOCK");
  }

  return {
    allowed: reasons.length === 0,
    reasons,
    matchedAllergens: allergenCheck.matchedAllergens,
  };
}

export function requiresHighBudgetConfirmation(totalPaise: number): boolean {
  return totalPaise > HIGH_BUDGET_THRESHOLD_PAISE;
}
