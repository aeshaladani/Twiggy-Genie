import { eq } from "drizzle-orm";
import { z } from "zod";
import { type Db, dishes, restaurants } from "@/db/index.ts";
import type { UserProfileRecord } from "./auth.ts";
import { NotFoundError } from "./errors.ts";
import { calculateEtaMin } from "./eta.ts";
import {
  type DishDiet,
  type GuardrailBlockCode,
  evaluateDishSafety,
  isRestaurantOpen,
} from "./guardrails.ts";

export interface CatalogRestaurant {
  id: string;
  name: string;
  description: string;
  cuisines: string[];
  city: string;
  area: string | null;
  lat: number;
  lng: number;
  rating: number;
  isOpen: boolean;
  openHours: string;
  avgPrepTimeMin: number;
}

export interface CatalogDish {
  id: string;
  restaurantId: string;
  name: string;
  description: string;
  cuisine: string;
  diet: DishDiet;
  isJainFriendly: boolean;
  spiceLevel: number;
  allergens: string[];
  pricePaise: number;
  prepTimeMin: number;
  rating: number;
  isAvailable: boolean;
}

export interface CatalogStore {
  listRestaurants(): Promise<CatalogRestaurant[]>;
  listDishesByRestaurantIds(restaurantIds: string[]): Promise<CatalogDish[]>;
  findRestaurantById(restaurantId: string): Promise<CatalogRestaurant | null>;
  findDishById(dishId: string): Promise<CatalogDish | null>;
}

export function createDrizzleCatalogStore(db: Db): CatalogStore {
  return {
    async listRestaurants() {
      return db.select().from(restaurants);
    },
    async listDishesByRestaurantIds(restaurantIds) {
      if (restaurantIds.length === 0) return [];
      const all = await db.select().from(dishes);
      const idSet = new Set(restaurantIds);
      return all.filter((d) => idSet.has(d.restaurantId));
    },
    async findRestaurantById(restaurantId) {
      const [row] = await db
        .select()
        .from(restaurants)
        .where(eq(restaurants.id, restaurantId))
        .limit(1);
      return row ?? null;
    },
    async findDishById(dishId) {
      const [row] = await db.select().from(dishes).where(eq(dishes.id, dishId)).limit(1);
      return row ?? null;
    },
  };
}

export const searchRestaurantsSchema = z.object({
  query: z.string().trim().optional(),
  city: z.string().trim().optional(),
  cuisine: z.string().trim().optional(),
  maxPricePaise: z.number().int().min(0).optional(),
  minRating: z.number().finite().min(0).max(5).optional(),
  maxEtaMin: z.number().int().min(1).optional(),
  spiceMin: z.number().int().min(0).max(3).optional(),
  openOnly: z.boolean().default(true),
  limit: z.number().int().min(1).max(50).default(10),
});

export const getMenuSchema = z.object({
  restaurantId: z.string().trim().min(1),
  cuisine: z.string().trim().optional(),
  maxPricePaise: z.number().int().min(0).optional(),
  spiceMin: z.number().int().min(0).max(3).optional(),
  includeUnavailable: z.boolean().default(false),
});

export async function searchRestaurants(
  store: CatalogStore,
  profile: Pick<UserProfileRecord, "city" | "lat" | "lng" | "diet" | "allergens">,
  rawInput: unknown = {},
  now: Date = new Date(),
) {
  const input = searchRestaurantsSchema.parse(rawInput);
  const allRestaurants = await store.listRestaurants();

  const targetCity = (input.city ?? profile.city).trim().toLowerCase();
  const queryLower = input.query?.toLowerCase();
  const cuisineLower = input.cuisine?.toLowerCase();

  const candidates = allRestaurants.filter((r) => {
    if (r.city.trim().toLowerCase() !== targetCity) return false;
    if (input.openOnly && !isRestaurantOpen(r, now)) return false;
    if (input.minRating !== undefined && r.rating < input.minRating) return false;
    if (cuisineLower && !r.cuisines.some((c) => c.toLowerCase().includes(cuisineLower))) {
      return false;
    }
    const etaMin = calculateEtaMin(
      r.avgPrepTimeMin,
      { lat: r.lat, lng: r.lng },
      { lat: profile.lat, lng: profile.lng },
    );
    if (input.maxEtaMin !== undefined && etaMin > input.maxEtaMin) return false;
    return true;
  });

  const allDishes = await store.listDishesByRestaurantIds(candidates.map((r) => r.id));
  const dishesByRest = new Map<string, CatalogDish[]>();
  for (const d of allDishes) {
    const list = dishesByRest.get(d.restaurantId) ?? [];
    list.push(d);
    dishesByRest.set(d.restaurantId, list);
  }

  const results = candidates
    .map((r) => {
      const restDishes = dishesByRest.get(r.id) ?? [];
      const matchingDishes = restDishes.filter((d) => {
        const safety = evaluateDishSafety(profile, r, d, now);
        if (!safety.allowed) return false;
        if (input.maxPricePaise !== undefined && d.pricePaise > input.maxPricePaise) return false;
        if (input.spiceMin !== undefined && d.spiceLevel < input.spiceMin) return false;
        if (cuisineLower && !d.cuisine.toLowerCase().includes(cuisineLower)) return false;
        if (
          queryLower &&
          !d.name.toLowerCase().includes(queryLower) &&
          !d.description.toLowerCase().includes(queryLower) &&
          !r.name.toLowerCase().includes(queryLower) &&
          !r.cuisines.some((c) => c.toLowerCase().includes(queryLower))
        ) {
          return false;
        }
        return true;
      });

      const etaMin = calculateEtaMin(
        r.avgPrepTimeMin,
        { lat: r.lat, lng: r.lng },
        { lat: profile.lat, lng: profile.lng },
      );

      return {
        id: r.id,
        name: r.name,
        description: r.description,
        cuisines: r.cuisines,
        city: r.city,
        area: r.area,
        rating: r.rating,
        isOpen: isRestaurantOpen(r, now),
        etaMin,
        matchingDishCount: matchingDishes.length,
      };
    })
    .filter((r) => {
      if (
        queryLower ||
        input.maxPricePaise !== undefined ||
        input.spiceMin !== undefined ||
        profile.diet === "jain" ||
        profile.allergens.length > 0
      ) {
        return r.matchingDishCount > 0;
      }
      return true;
    })
    .sort((a, b) => b.rating - a.rating || a.etaMin - b.etaMin)
    .slice(0, input.limit);

  return { restaurants: results };
}

export async function getMenu(
  store: CatalogStore,
  profile: Pick<UserProfileRecord, "lat" | "lng" | "diet" | "allergens">,
  rawInput: unknown,
  now: Date = new Date(),
) {
  const input = getMenuSchema.parse(rawInput);
  const restaurant = await store.findRestaurantById(input.restaurantId);
  if (!restaurant) {
    throw new NotFoundError(`Restaurant "${input.restaurantId}" not found`, "RESTAURANT_NOT_FOUND");
  }

  const restDishes = await store.listDishesByRestaurantIds([restaurant.id]);
  const cuisineLower = input.cuisine?.toLowerCase();

  const filtered = restDishes.filter((d) => {
    if (!input.includeUnavailable && !d.isAvailable) return false;
    if (cuisineLower && !d.cuisine.toLowerCase().includes(cuisineLower)) return false;
    if (input.maxPricePaise !== undefined && d.pricePaise > input.maxPricePaise) return false;
    if (input.spiceMin !== undefined && d.spiceLevel < input.spiceMin) return false;
    return true;
  });

  const etaMin = calculateEtaMin(
    restaurant.avgPrepTimeMin,
    { lat: restaurant.lat, lng: restaurant.lng },
    { lat: profile.lat, lng: profile.lng },
  );

  return {
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      isOpen: isRestaurantOpen(restaurant, now),
      openHours: restaurant.openHours,
      etaMin,
    },
    dishes: filtered.map((d) => {
      const safety = evaluateDishSafety(profile, restaurant, d, now);
      return {
        id: d.id,
        name: d.name,
        description: d.description,
        cuisine: d.cuisine,
        diet: d.diet,
        isJainFriendly: d.isJainFriendly,
        spiceLevel: d.spiceLevel,
        allergens: d.allergens,
        pricePaise: d.pricePaise,
        prepTimeMin: d.prepTimeMin,
        rating: d.rating,
        isAvailable: d.isAvailable,
        safeForUser: safety.allowed,
        blockedReasons: safety.reasons as GuardrailBlockCode[],
        matchedAllergens: safety.matchedAllergens,
      };
    }),
  };
}
