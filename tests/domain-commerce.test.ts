import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { UserProfileRecord } from "@/domain/auth.ts";
import { type CartItemRow, type CartRow, addToCart, viewCart } from "@/domain/cart.ts";
import { type CatalogDish, type CatalogRestaurant, getMenu, searchRestaurants } from "@/domain/catalog.ts";
import { ConflictError, DomainError, NotFoundError } from "@/domain/errors.ts";
import { calculateEtaMin } from "@/domain/eta.ts";
import {
  checkAllergenSafety,
  evaluateDishSafety,
  isDietAllowed,
  isWithinOpenHours,
} from "@/domain/guardrails.ts";
import {
  type OrderConfirmationRecord,
  type OrderEventRecord,
  type OrderRecord,
  type OrderStore,
  cancelOrder,
  computeOrderLifecycle,
  placeOrder,
  previewOrder,
  trackOrder,
} from "@/domain/orders.ts";
import { calculateOrderPricing } from "@/domain/pricing.ts";

// 13:00 IST (07:30 UTC) — within standard 10:00-23:00 openHours
const OPEN_NOW = new Date("2026-12-21T07:30:00.000Z");

const sampleRestaurants: CatalogRestaurant[] = [
  {
    id: "rest-1",
    name: "Spice Garden",
    description: "Andhra & North Indian",
    cuisines: ["Andhra", "North Indian"],
    city: "Bengaluru",
    area: "Indiranagar",
    lat: 12.9716,
    lng: 77.6412,
    rating: 4.6,
    isOpen: true,
    openHours: "10:00-23:00",
    avgPrepTimeMin: 15,
  },
  {
    id: "rest-2",
    name: "Night Owl",
    description: "Closed daytime",
    cuisines: ["Mughlai"],
    city: "Bengaluru",
    area: "Koramangala",
    lat: 12.9352,
    lng: 77.6245,
    rating: 4.5,
    isOpen: false,
    openHours: "19:00-02:00",
    avgPrepTimeMin: 20,
  },
];

const sampleDishes: CatalogDish[] = [
  {
    id: "dish-veg",
    restaurantId: "rest-1",
    name: "Spicy Paneer Bowl",
    description: "Fiery paneer",
    cuisine: "Andhra",
    diet: "veg",
    isJainFriendly: false,
    spiceLevel: 3,
    allergens: ["dairy"],
    pricePaise: 24900,
    prepTimeMin: 12,
    rating: 4.7,
    isAvailable: true,
  },
  {
    id: "dish-jain",
    restaurantId: "rest-1",
    name: "Jain Dal Khichdi",
    description: "No onion no garlic",
    cuisine: "North Indian",
    diet: "veg",
    isJainFriendly: true,
    spiceLevel: 1,
    allergens: ["dairy"],
    pricePaise: 20000,
    prepTimeMin: 10,
    rating: 4.5,
    isAvailable: true,
  },
  {
    id: "dish-peanut",
    restaurantId: "rest-1",
    name: "Peanut Masala",
    description: "Roasted peanuts",
    cuisine: "Andhra",
    diet: "veg",
    isJainFriendly: true,
    spiceLevel: 2,
    allergens: ["peanut"],
    pricePaise: 15000,
    prepTimeMin: 8,
    rating: 4.3,
    isAvailable: true,
  },
  {
    id: "dish-egg",
    restaurantId: "rest-1",
    name: "Egg Curry",
    description: "Boiled eggs",
    cuisine: "North Indian",
    diet: "eggetarian",
    isJainFriendly: false,
    spiceLevel: 2,
    allergens: ["egg"],
    pricePaise: 22000,
    prepTimeMin: 15,
    rating: 4.4,
    isAvailable: true,
  },
  {
    id: "dish-feast",
    restaurantId: "rest-1",
    name: "Grand Feast Box",
    description: "Party box",
    cuisine: "North Indian",
    diet: "veg",
    isJainFriendly: false,
    spiceLevel: 1,
    allergens: [],
    pricePaise: 249900,
    prepTimeMin: 30,
    rating: 4.8,
    isAvailable: true,
  },
  {
    id: "dish-closed-rest",
    restaurantId: "rest-2",
    name: "Butter Chicken",
    description: "Rich gravy",
    cuisine: "Mughlai",
    diet: "nonveg",
    isJainFriendly: false,
    spiceLevel: 1,
    allergens: ["dairy"],
    pricePaise: 35000,
    prepTimeMin: 20,
    rating: 4.6,
    isAvailable: true,
  },
];

function makeProfile(overrides: Partial<UserProfileRecord> = {}): UserProfileRecord {
  return {
    userId: overrides.userId ?? randomUUID(),
    city: "Bengaluru",
    address: "100ft Road, Indiranagar",
    lat: 12.9716,
    lng: 77.6412,
    diet: "veg",
    allergens: ["peanut"],
    defaultBudgetPaise: 50000,
    updatedAt: new Date(),
    ...overrides,
  };
}

function createInMemoryOrderStore(): OrderStore & {
  orders: Map<string, OrderRecord>;
} {
  const carts = new Map<string, CartRow>();
  const cartItems = new Map<string, CartItemRow[]>();
  const confirmations = new Map<string, OrderConfirmationRecord>();
  const orders = new Map<string, OrderRecord>();
  const events = new Map<string, OrderEventRecord[]>();

  return {
    orders,
    async listRestaurants() {
      return sampleRestaurants;
    },
    async listDishesByRestaurantIds(ids) {
      const set = new Set(ids);
      return sampleDishes.filter((d) => set.has(d.restaurantId));
    },
    async findRestaurantById(id) {
      return sampleRestaurants.find((r) => r.id === id) ?? null;
    },
    async findDishById(id) {
      return sampleDishes.find((d) => d.id === id) ?? null;
    },
    async getOrCreateCart(userId) {
      let cart = carts.get(userId);
      if (!cart) {
        cart = { id: randomUUID(), userId, restaurantId: null };
        carts.set(userId, cart);
        cartItems.set(cart.id, []);
      }
      return cart;
    },
    async listCartItems(cartId) {
      return [...(cartItems.get(cartId) ?? [])];
    },
    async setCartRestaurant(cartId, restaurantId) {
      for (const c of carts.values()) {
        if (c.id === cartId) c.restaurantId = restaurantId;
      }
    },
    async upsertCartItem(cartId, dishId, quantity) {
      const list = cartItems.get(cartId) ?? [];
      const idx = list.findIndex((i) => i.dishId === dishId);
      if (idx >= 0) {
        list[idx] = { ...list[idx], quantity };
      } else {
        list.push({ id: randomUUID(), cartId, dishId, quantity });
      }
      cartItems.set(cartId, list);
    },
    async deleteCartItem(cartId, dishId) {
      const list = cartItems.get(cartId) ?? [];
      cartItems.set(
        cartId,
        list.filter((i) => i.dishId !== dishId),
      );
    },
    async clearCartItems(cartId) {
      cartItems.set(cartId, []);
      for (const c of carts.values()) {
        if (c.id === cartId) c.restaurantId = null;
      }
    },
    async createConfirmation(input) {
      const rec: OrderConfirmationRecord = {
        id: randomUUID(),
        userId: input.userId,
        cartHash: input.cartHash,
        restaurantId: input.restaurantId,
        subtotalPaise: input.subtotalPaise,
        deliveryFeePaise: input.deliveryFeePaise,
        taxPaise: input.taxPaise,
        totalPaise: input.totalPaise,
        requiresHighBudgetAck: input.requiresHighBudgetAck,
        highBudgetConfirmed: false,
        expiresAt: input.expiresAt,
        consumedAt: null,
        createdAt: new Date(),
      };
      confirmations.set(rec.id, rec);
      return rec;
    },
    async findConfirmationById(confirmationId, userId) {
      const c = confirmations.get(confirmationId);
      if (!c || c.userId !== userId) return null;
      return c;
    },
    async consumeConfirmationAtomically(confirmationId, userId, highBudgetConfirmed, consumedAt) {
      const c = confirmations.get(confirmationId);
      if (!c || c.userId !== userId || c.consumedAt !== null) return null;
      c.consumedAt = consumedAt;
      c.highBudgetConfirmed = highBudgetConfirmed;
      return c;
    },
    async createOrderWithItems(input) {
      const order: OrderRecord = {
        id: randomUUID(),
        userId: input.userId,
        restaurantId: input.restaurantId,
        status: "PLACED",
        subtotalPaise: input.subtotalPaise,
        deliveryFeePaise: input.deliveryFeePaise,
        taxPaise: input.taxPaise,
        totalPaise: input.totalPaise,
        etaMin: input.etaMin,
        deliveryAddress: input.deliveryAddress,
        statusUpdatedAt: input.now,
        createdAt: input.now,
      };
      orders.set(order.id, order);
      events.set(order.id, [
        {
          id: randomUUID(),
          orderId: order.id,
          status: "PLACED",
          note: "Order placed",
          createdAt: input.now,
        },
      ]);
      await this.clearCartItems(input.cartId);
      return order;
    },
    async findOrderById(orderId, userId) {
      const o = orders.get(orderId);
      if (!o || o.userId !== userId) return null;
      return o;
    },
    async listOrderEvents(orderId) {
      return events.get(orderId) ?? [];
    },
    async cancelOrderRecord(orderId, userId, reason, now) {
      const o = orders.get(orderId);
      if (!o || o.userId !== userId) return null;
      o.status = "CANCELLED";
      o.statusUpdatedAt = now;
      const list = events.get(orderId) ?? [];
      list.push({
        id: randomUUID(),
        orderId,
        status: "CANCELLED",
        note: reason,
        createdAt: now,
      });
      events.set(orderId, list);
      return o;
    },
  };
}

describe("pricing and ETA", () => {
  it("computes ₹30 delivery fee + 5% GST in integer paise", () => {
    const pricing = calculateOrderPricing([{ unitPricePaise: 24900, quantity: 1 }]);
    expect(pricing).toEqual({
      subtotalPaise: 24900,
      deliveryFeePaise: 3000,
      taxPaise: 1245,
      totalPaise: 29145,
    });
  });

  it("computes ETA = prepTimeMin + distance-based travel time", () => {
    const etaSameSpot = calculateEtaMin(12, { lat: 12.9716, lng: 77.6412 }, { lat: 12.9716, lng: 77.6412 });
    expect(etaSameSpot).toBe(20); // 12 + min 8

    const etaFar = calculateEtaMin(15, { lat: 12.9716, lng: 77.6412 }, { lat: 12.9352, lng: 77.6245 });
    expect(etaFar).toBeGreaterThan(20);
  });
});

describe("guardrails", () => {
  it("blocks user allergens and treats missing allergen data as unsafe", () => {
    expect(checkAllergenSafety(["peanut"], ["peanut"]).safe).toBe(false);
    expect(checkAllergenSafety(["peanut"], null).safe).toBe(false);
    expect(checkAllergenSafety(["peanut"], undefined).safe).toBe(false);
    expect(checkAllergenSafety([], null).safe).toBe(true);
  });

  it("enforces veg, jain, eggetarian, and nonveg diets", () => {
    expect(isDietAllowed("veg", { diet: "veg", isJainFriendly: false })).toBe(true);
    expect(isDietAllowed("veg", { diet: "eggetarian", isJainFriendly: false })).toBe(false);
    expect(isDietAllowed("jain", { diet: "veg", isJainFriendly: false })).toBe(false);
    expect(isDietAllowed("jain", { diet: "veg", isJainFriendly: true })).toBe(true);
    expect(isDietAllowed("eggetarian", { diet: "eggetarian", isJainFriendly: false })).toBe(true);
    expect(isDietAllowed("eggetarian", { diet: "nonveg", isJainFriendly: false })).toBe(false);
    expect(isDietAllowed("nonveg", { diet: "nonveg", isJainFriendly: false })).toBe(true);
  });

  it("handles overnight openHours in Asia/Kolkata", () => {
    // 23:30 IST = 18:00 UTC
    expect(isWithinOpenHours("19:00-02:00", new Date("2026-12-21T18:00:00.000Z"))).toBe(true);
    // 13:00 IST = 07:30 UTC
    expect(isWithinOpenHours("19:00-02:00", OPEN_NOW)).toBe(false);
    expect(isWithinOpenHours("Closed", OPEN_NOW)).toBe(false);
  });

  it("blocks closed restaurants and unavailable dishes", () => {
    const res = evaluateDishSafety(
      { diet: "nonveg", allergens: [] },
      sampleRestaurants[1],
      { ...sampleDishes[5], isAvailable: false },
      OPEN_NOW,
    );
    expect(res.allowed).toBe(false);
    expect(res.reasons).toEqual(["RESTAURANT_CLOSED", "UNAVAILABLE"]);
  });
});

describe("catalog, cart, confirmation, and concurrency", () => {
  it("filters restaurants and marks unsafe dishes on menu", async () => {
    const store = createInMemoryOrderStore();
    const profile = makeProfile({ diet: "veg", allergens: ["peanut"] });

    const search = await searchRestaurants(store, profile, { spiceMin: 3, maxEtaMin: 30 }, OPEN_NOW);
    expect(search.restaurants).toHaveLength(1);
    expect(search.restaurants[0].id).toBe("rest-1");

    const menu = await getMenu(store, profile, { restaurantId: "rest-1" }, OPEN_NOW);
    const peanutDish = menu.dishes.find((d) => d.id === "dish-peanut")!;
    expect(peanutDish.safeForUser).toBe(false);
    expect(peanutDish.blockedReasons).toContain("ALLERGEN_BLOCK");
  });

  it("rejects unsafe or closed-restaurant items in addToCart", async () => {
    const store = createInMemoryOrderStore();
    const profile = makeProfile({ diet: "veg", allergens: ["peanut"] });

    await expect(
      addToCart(store, profile, { dishId: "dish-peanut", quantity: 1 }, OPEN_NOW),
    ).rejects.toThrow(DomainError);

    await expect(
      addToCart(store, profile, { dishId: "dish-egg", quantity: 1 }, OPEN_NOW),
    ).rejects.toThrow(DomainError);

    await expect(
      addToCart(store, makeProfile({ diet: "nonveg", allergens: [] }), { dishId: "dish-closed-rest", quantity: 1 }, OPEN_NOW),
    ).rejects.toThrow(DomainError);
  });

  it("enforces expiry, single-use, cart modification, ownership, and ₹2,000 high-budget gate", async () => {
    const store = createInMemoryOrderStore();
    const profile = makeProfile({ diet: "veg", allergens: ["peanut"], defaultBudgetPaise: 400000 });
    const otherProfile = makeProfile({ diet: "veg", allergens: ["peanut"] });

    await addToCart(store, profile, { dishId: "dish-veg", quantity: 1 }, OPEN_NOW);
    const preview = await previewOrder(store, profile, {}, OPEN_NOW);

    // Ownership check
    await expect(
      placeOrder(store, otherProfile, { confirmationId: preview.confirmationId }, OPEN_NOW),
    ).rejects.toThrow(NotFoundError);

    // Expiry check (6 minutes later)
    await expect(
      placeOrder(
        store,
        profile,
        { confirmationId: preview.confirmationId },
        new Date(OPEN_NOW.getTime() + 6 * 60 * 1000),
      ),
    ).rejects.toThrow(DomainError);

    // Cart modification invalidates confirmation
    await addToCart(store, profile, { dishId: "dish-jain", quantity: 1 }, OPEN_NOW);
    await expect(
      placeOrder(store, profile, { confirmationId: preview.confirmationId }, OPEN_NOW),
    ).rejects.toThrow(ConflictError);

    // High-budget > ₹2,000 gate
    await addToCart(store, profile, { dishId: "dish-feast", quantity: 1 }, OPEN_NOW);
    const highPreview = await previewOrder(store, profile, {}, OPEN_NOW);
    expect(highPreview.requiresHighBudgetAck).toBe(true);

    await expect(
      placeOrder(store, profile, { confirmationId: highPreview.confirmationId, confirmHighValue: false }, OPEN_NOW),
    ).rejects.toThrow(DomainError);

    const placed = await placeOrder(
      store,
      profile,
      { confirmationId: highPreview.confirmationId, confirmHighValue: true },
      OPEN_NOW,
    );
    expect(placed.status).toBe("PLACED");

    // Reuse fails
    await expect(
      placeOrder(
        store,
        profile,
        { confirmationId: highPreview.confirmationId, confirmHighValue: true },
        OPEN_NOW,
      ),
    ).rejects.toThrow(ConflictError);
  });

  it("prevents double-placement under concurrent placeOrder calls", async () => {
    const store = createInMemoryOrderStore();
    const profile = makeProfile({ diet: "veg", allergens: ["peanut"] });

    await addToCart(store, profile, { dishId: "dish-veg", quantity: 1 }, OPEN_NOW);
    const preview = await previewOrder(store, profile, {}, OPEN_NOW);

    const results = await Promise.allSettled([
      placeOrder(store, profile, { confirmationId: preview.confirmationId }, OPEN_NOW),
      placeOrder(store, profile, { confirmationId: preview.confirmationId }, OPEN_NOW),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(store.orders.size).toBe(1);
    expect((await viewCart(store, profile, OPEN_NOW)).items).toHaveLength(0);
  });

  it("computes order lifecycle from timestamps and enforces cancel rules", async () => {
    const store = createInMemoryOrderStore();
    const profile = makeProfile({ diet: "veg", allergens: ["peanut"] });

    await addToCart(store, profile, { dishId: "dish-veg", quantity: 1 }, OPEN_NOW);
    const preview = await previewOrder(store, profile, {}, OPEN_NOW);
    const placed = await placeOrder(store, profile, { confirmationId: preview.confirmationId }, OPEN_NOW);

    const order = store.orders.get(placed.orderId)!;
    expect(computeOrderLifecycle(order, OPEN_NOW)).toBe("PLACED");
    expect(computeOrderLifecycle(order, new Date(OPEN_NOW.getTime() + 3 * 60000))).toBe("ACCEPTED");
    expect(computeOrderLifecycle(order, new Date(OPEN_NOW.getTime() + 6 * 60000))).toBe("PREPARING");
    expect(computeOrderLifecycle(order, new Date(OPEN_NOW.getTime() + (order.etaMin - 2) * 60000))).toBe("OUT_FOR_DELIVERY");
    expect(computeOrderLifecycle(order, new Date(OPEN_NOW.getTime() + order.etaMin * 60000))).toBe("DELIVERED");

    // Cannot cancel once PREPARING
    await expect(
      cancelOrder(store, profile.userId, { orderId: order.id }, new Date(OPEN_NOW.getTime() + 6 * 60000)),
    ).rejects.toThrow(ConflictError);

    // Can cancel while PLACED
    const cancelled = await cancelOrder(store, profile.userId, { orderId: order.id, reason: "Changed mind" }, OPEN_NOW);
    expect(cancelled.status).toBe("CANCELLED");

    const tracked = await trackOrder(store, profile.userId, order.id, OPEN_NOW);
    expect(tracked.status).toBe("CANCELLED");
    expect(tracked.timeline).toHaveLength(2);
  });
});
