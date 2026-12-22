import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { type Db, cartItems, carts } from "@/db/index.ts";
import type { UserProfileRecord } from "./auth.ts";
import type { CatalogDish, CatalogRestaurant, CatalogStore } from "./catalog.ts";
import { ConflictError, DomainError, NotFoundError } from "./errors.ts";
import { calculateEtaMin } from "./eta.ts";
import { evaluateDishSafety, isRestaurantOpen, requiresHighBudgetConfirmation } from "./guardrails.ts";
import { calculateOrderPricing } from "./pricing.ts";

export interface CartRow {
  id: string;
  userId: string;
  restaurantId: string | null;
}

export interface CartItemRow {
  id: string;
  cartId: string;
  dishId: string;
  quantity: number;
}

export interface CartStore extends CatalogStore {
  getOrCreateCart(userId: string): Promise<CartRow>;
  listCartItems(cartId: string): Promise<CartItemRow[]>;
  setCartRestaurant(cartId: string, restaurantId: string | null): Promise<void>;
  upsertCartItem(cartId: string, dishId: string, quantity: number): Promise<void>;
  deleteCartItem(cartId: string, dishId: string): Promise<void>;
  clearCartItems(cartId: string): Promise<void>;
}

export function createDrizzleCartStore(db: Db, catalogStore: CatalogStore): CartStore {
  return {
    ...catalogStore,
    async getOrCreateCart(userId) {
      const [existing] = await db.select().from(carts).where(eq(carts.userId, userId)).limit(1);
      if (existing) return existing;
      const [created] = await db.insert(carts).values({ userId }).returning();
      return created;
    },
    async listCartItems(cartId) {
      return db.select().from(cartItems).where(eq(cartItems.cartId, cartId));
    },
    async setCartRestaurant(cartId, restaurantId) {
      await db
        .update(carts)
        .set({ restaurantId, updatedAt: new Date() })
        .where(eq(carts.id, cartId));
    },
    async upsertCartItem(cartId, dishId, quantity) {
      await db
        .insert(cartItems)
        .values({ cartId, dishId, quantity })
        .onConflictDoUpdate({
          target: [cartItems.cartId, cartItems.dishId],
          set: { quantity },
        });
    },
    async deleteCartItem(cartId, dishId) {
      await db
        .delete(cartItems)
        .where(and(eq(cartItems.cartId, cartId), eq(cartItems.dishId, dishId)));
    },
    async clearCartItems(cartId) {
      await db.delete(cartItems).where(eq(cartItems.cartId, cartId));
      await db
        .update(carts)
        .set({ restaurantId: null, updatedAt: new Date() })
        .where(eq(carts.id, cartId));
    },
  };
}

export const addToCartSchema = z.object({
  dishId: z.string().trim().min(1),
  quantity: z.number().int().min(1).max(20),
  mode: z.enum(["add", "set"]).default("add"),
  replaceCartIfDifferentRestaurant: z.boolean().default(false),
});

export const updateCartItemSchema = z.object({
  dishId: z.string().trim().min(1),
  quantity: z.number().int().min(0).max(20),
});

export interface CartView {
  restaurant: {
    id: string;
    name: string;
    isOpen: boolean;
  } | null;
  items: Array<{
    dishId: string;
    name: string;
    quantity: number;
    unitPricePaise: number;
    lineTotalPaise: number;
  }>;
  subtotalPaise: number;
  deliveryFeePaise: number;
  taxPaise: number;
  totalPaise: number;
  etaMin: number | null;
  warnings: string[];
}

export async function viewCart(
  store: CartStore,
  profile: UserProfileRecord,
  now: Date = new Date(),
): Promise<CartView> {
  const cart = await store.getOrCreateCart(profile.userId);
  const rows = await store.listCartItems(cart.id);

  if (rows.length === 0 || !cart.restaurantId) {
    return {
      restaurant: null,
      items: [],
      subtotalPaise: 0,
      deliveryFeePaise: 0,
      taxPaise: 0,
      totalPaise: 0,
      etaMin: null,
      warnings: [],
    };
  }

  const restaurant: CatalogRestaurant | null = await store.findRestaurantById(cart.restaurantId);
  const detailedItems: Array<{
    dish: CatalogDish;
    quantity: number;
  }> = [];

  for (const row of rows) {
    const dish = await store.findDishById(row.dishId);
    if (dish) {
      detailedItems.push({ dish, quantity: row.quantity });
    }
  }

  const pricing = calculateOrderPricing(
    detailedItems.map((i) => ({ unitPricePaise: i.dish.pricePaise, quantity: i.quantity })),
  );

  const maxPrep = detailedItems.reduce((acc, i) => Math.max(acc, i.dish.prepTimeMin), 0);
  const etaMin = restaurant
    ? calculateEtaMin(maxPrep, { lat: restaurant.lat, lng: restaurant.lng }, { lat: profile.lat, lng: profile.lng })
    : null;

  const warnings: string[] = [];
  if (restaurant && !isRestaurantOpen(restaurant, now)) {
    warnings.push("RESTAURANT_CLOSED");
  }
  if (pricing.totalPaise > profile.defaultBudgetPaise) {
    warnings.push("OVER_BUDGET");
  }
  if (requiresHighBudgetConfirmation(pricing.totalPaise)) {
    warnings.push("HIGH_BUDGET_CONFIRMATION_REQUIRED");
  }

  return {
    restaurant: restaurant
      ? { id: restaurant.id, name: restaurant.name, isOpen: isRestaurantOpen(restaurant, now) }
      : null,
    items: detailedItems.map((i) => ({
      dishId: i.dish.id,
      name: i.dish.name,
      quantity: i.quantity,
      unitPricePaise: i.dish.pricePaise,
      lineTotalPaise: i.dish.pricePaise * i.quantity,
    })),
    ...pricing,
    etaMin,
    warnings,
  };
}

export async function addToCart(
  store: CartStore,
  profile: UserProfileRecord,
  rawInput: unknown,
  now: Date = new Date(),
): Promise<CartView> {
  const input = addToCartSchema.parse(rawInput);
  const dish = await store.findDishById(input.dishId);
  if (!dish) {
    throw new NotFoundError(`Dish "${input.dishId}" not found`, "DISH_NOT_FOUND");
  }
  const restaurant = await store.findRestaurantById(dish.restaurantId);
  if (!restaurant) {
    throw new NotFoundError(`Restaurant "${dish.restaurantId}" not found`, "RESTAURANT_NOT_FOUND");
  }

  const safety = evaluateDishSafety(profile, restaurant, dish, now);
  if (!safety.allowed) {
    const primary = safety.reasons[0];
    const detail =
      primary === "ALLERGEN_BLOCK"
        ? `Dish contains restricted allergen(s): ${safety.matchedAllergens.join(", ")}`
        : primary === "DIET_BLOCK"
          ? `Dish "${dish.name}" is not compatible with ${profile.diet} diet`
          : primary === "RESTAURANT_CLOSED"
            ? `Restaurant "${restaurant.name}" is currently closed`
            : `Dish "${dish.name}" is currently unavailable`;
    throw new DomainError(primary, detail, 422);
  }

  const cart = await store.getOrCreateCart(profile.userId);
  const existingItems = await store.listCartItems(cart.id);

  if (cart.restaurantId && cart.restaurantId !== restaurant.id && existingItems.length > 0) {
    if (!input.replaceCartIfDifferentRestaurant) {
      throw new ConflictError(
        "Cart already contains items from another restaurant. Set replaceCartIfDifferentRestaurant=true to replace.",
        "MIXED_RESTAURANT",
      );
    }
    await store.clearCartItems(cart.id);
  }

  if (cart.restaurantId !== restaurant.id) {
    await store.setCartRestaurant(cart.id, restaurant.id);
  }

  const existing = existingItems.find((i) => i.dishId === dish.id && cart.restaurantId === restaurant.id);
  const nextQty =
    input.mode === "set"
      ? input.quantity
      : Math.min(20, (existing?.quantity ?? 0) + input.quantity);
  await store.upsertCartItem(cart.id, dish.id, nextQty);

  return viewCart(store, profile, now);
}

export async function updateCartItem(
  store: CartStore,
  profile: UserProfileRecord,
  rawInput: unknown,
  now: Date = new Date(),
): Promise<CartView> {
  const input = updateCartItemSchema.parse(rawInput);
  const cart = await store.getOrCreateCart(profile.userId);

  if (input.quantity === 0) {
    await store.deleteCartItem(cart.id, input.dishId);
    const remaining = await store.listCartItems(cart.id);
    if (remaining.length === 0) {
      await store.setCartRestaurant(cart.id, null);
    }
    return viewCart(store, profile, now);
  }

  const dish = await store.findDishById(input.dishId);
  if (!dish) {
    throw new NotFoundError(`Dish "${input.dishId}" not found`, "DISH_NOT_FOUND");
  }
  const restaurant = await store.findRestaurantById(dish.restaurantId);
  if (!restaurant) {
    throw new NotFoundError(`Restaurant "${dish.restaurantId}" not found`, "RESTAURANT_NOT_FOUND");
  }

  const safety = evaluateDishSafety(profile, restaurant, dish, now);
  if (!safety.allowed) {
    throw new DomainError(safety.reasons[0], `Dish "${dish.name}" failed safety check`, 422);
  }

  await store.upsertCartItem(cart.id, dish.id, input.quantity);
  return viewCart(store, profile, now);
}

export async function clearCart(store: CartStore, profile: UserProfileRecord): Promise<CartView> {
  const cart = await store.getOrCreateCart(profile.userId);
  await store.clearCartItems(cart.id);
  return viewCart(store, profile);
}
