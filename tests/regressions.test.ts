import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { buildGenieSystemPrompt } from "@/agent/prompt.ts";
import { stripMarkdownMarkers } from "@/app/_components/GenieChat.tsx";
import type { UserProfileRecord } from "@/domain/auth.ts";
import { type CartItemRow, type CartRow, addToCart } from "@/domain/cart.ts";
import type { CatalogDish, CatalogRestaurant } from "@/domain/catalog.ts";
import { DomainError } from "@/domain/errors.ts";
import {
  type OrderConfirmationRecord,
  type OrderEventRecord,
  type OrderRecord,
  type OrderStore,
  placeOrder,
  previewOrder,
} from "@/domain/orders.ts";

const OPEN_NOW = new Date("2026-12-22T07:30:00.000Z");

const restaurant: CatalogRestaurant = {
  id: "rest-1",
  name: "Meghana Spice Kitchen",
  description: "Andhra food",
  cuisines: ["Andhra", "North Indian"],
  city: "Bengaluru",
  area: "Indiranagar",
  lat: 12.9716,
  lng: 77.6412,
  rating: 4.6,
  isOpen: true,
  openHours: "10:00-23:00",
  avgPrepTimeMin: 15,
};

const gulabJamun: CatalogDish = {
  id: "dish-010",
  restaurantId: "rest-1",
  name: "Gulab Jamun (2 pcs)",
  description: "Warm milk dumplings",
  cuisine: "North Indian",
  diet: "veg",
  isJainFriendly: true,
  spiceLevel: 0,
  allergens: ["dairy", "gluten"],
  pricePaise: 9900,
  prepTimeMin: 8,
  rating: 4.6,
  isAvailable: true,
};

function makeProfile(budgetPaise = 200000): UserProfileRecord {
  return {
    userId: randomUUID(),
    city: "Bengaluru",
    address: "Indiranagar",
    lat: 12.9716,
    lng: 77.6412,
    diet: "veg",
    allergens: [],
    defaultBudgetPaise: budgetPaise,
    updatedAt: new Date(),
  };
}

function createStore(): OrderStore {
  const carts = new Map<string, CartRow>();
  const cartItems = new Map<string, CartItemRow[]>();
  const confirmations = new Map<string, OrderConfirmationRecord>();
  const orders = new Map<string, OrderRecord>();
  const events = new Map<string, OrderEventRecord[]>();

  return {
    async listRestaurants() {
      return [restaurant];
    },
    async listDishesByRestaurantIds() {
      return [gulabJamun];
    },
    async findRestaurantById(id) {
      return id === restaurant.id ? restaurant : null;
    },
    async findDishById(id) {
      return id === gulabJamun.id ? gulabJamun : null;
    },
    async getOrCreateCart(userId) {
      let c = carts.get(userId);
      if (!c) {
        c = { id: randomUUID(), userId, restaurantId: null };
        carts.set(userId, c);
        cartItems.set(c.id, []);
      }
      return c;
    },
    async listCartItems(cartId) {
      return [...(cartItems.get(cartId) ?? [])];
    },
    async setCartRestaurant(cartId, restaurantId) {
      for (const c of carts.values()) if (c.id === cartId) c.restaurantId = restaurantId;
    },
    async upsertCartItem(cartId, dishId, quantity) {
      const list = cartItems.get(cartId) ?? [];
      const idx = list.findIndex((i) => i.dishId === dishId);
      if (idx >= 0) list[idx] = { ...list[idx], quantity };
      else list.push({ id: randomUUID(), cartId, dishId, quantity });
      cartItems.set(cartId, list);
    },
    async deleteCartItem(cartId, dishId) {
      cartItems.set(
        cartId,
        (cartItems.get(cartId) ?? []).filter((i) => i.dishId !== dishId),
      );
    },
    async clearCartItems(cartId) {
      cartItems.set(cartId, []);
      for (const c of carts.values()) if (c.id === cartId) c.restaurantId = null;
    },
    async createConfirmation(input) {
      const rec: OrderConfirmationRecord = {
        id: randomUUID(),
        ...input,
        highBudgetConfirmed: false,
        consumedAt: null,
        createdAt: new Date(),
      };
      confirmations.set(rec.id, rec);
      return rec;
    },
    async findConfirmationById(id, userId) {
      const c = confirmations.get(id);
      return c && c.userId === userId ? c : null;
    },
    async consumeConfirmationAtomically(id, userId, highBudgetConfirmed, consumedAt) {
      const c = confirmations.get(id);
      if (!c || c.userId !== userId || c.consumedAt !== null) return null;
      c.consumedAt = consumedAt;
      c.highBudgetConfirmed = highBudgetConfirmed;
      return c;
    },
    async createOrderWithItems(input) {
      const order: OrderRecord = {
        id: randomUUID(),
        ...input,
        status: "PLACED",
        statusUpdatedAt: input.now,
        createdAt: input.now,
      };
      orders.set(order.id, order);
      events.set(order.id, []);
      await this.clearCartItems(input.cartId);
      return order;
    },
    async findOrderById(id, userId) {
      const o = orders.get(id);
      return o && o.userId === userId ? o : null;
    },
    async listOrderEvents(orderId) {
      return events.get(orderId) ?? [];
    },
    async cancelOrderRecord() {
      return null;
    },
  };
}

describe("cart quantity update & preview consistency", () => {
  it("sets exact quantity with mode='set' instead of incrementing, and matches previewOrder", async () => {
    const store = createStore();
    const profile = makeProfile(200000);

    await addToCart(store, profile, { dishId: "dish-010", quantity: 1 }, OPEN_NOW);
    const updated = await addToCart(
      store,
      profile,
      { dishId: "dish-010", quantity: 10, mode: "set" },
      OPEN_NOW,
    );
    expect(updated.items[0].quantity).toBe(10);

    const preview = await previewOrder(store, profile, {}, OPEN_NOW);
    expect(preview.items[0].quantity).toBe(10);

    // mode='add' still increments
    const addedMore = await addToCart(
      store,
      profile,
      { dishId: "dish-010", quantity: 2, mode: "add" },
      OPEN_NOW,
    );
    expect(addedMore.items[0].quantity).toBe(12);
  });
});

describe("domain-level budget enforcement", () => {
  it("allows preview when within budget, then blocks with BUDGET_EXCEEDED after quantity increase", async () => {
    const store = createStore();
    const profile = makeProfile(20000); // ₹200 budget

    // 1x ₹99 + ₹30 delivery + ₹4.95 GST = ₹133.95 <= ₹200
    await addToCart(store, profile, { dishId: "dish-010", quantity: 1 }, OPEN_NOW);
    const okPreview = await previewOrder(store, profile, {}, OPEN_NOW);
    expect(okPreview.totalPaise).toBe(13395);

    // Update to 3x ₹99 = ₹297 + ₹30 + ₹14.85 = ₹341.85 > ₹200
    await addToCart(store, profile, { dishId: "dish-010", quantity: 3, mode: "set" }, OPEN_NOW);
    await expect(previewOrder(store, profile, {}, OPEN_NOW)).rejects.toThrow(DomainError);
  });
});

describe("context retention & plain-text formatting", () => {
  it("includes plain-text, quantity mode='set', and context-retention instructions in prompt", () => {
    const prompt = buildGenieSystemPrompt({
      city: "Bengaluru",
      diet: "veg",
      allergens: ["peanut"],
      defaultBudgetPaise: 15000,
    });
    expect(prompt).toContain("NEVER use bold Markdown (**)");
    expect(prompt).toContain("mode='set'");
    expect(prompt).toContain("Preserve active constraints");
  });

  it("strips literal Markdown ** and * markers in chat UI helper", () => {
    expect(stripMarkdownMarkers("**Menu** for *today*:")).toBe("Menu for today:");
  });
});

describe("end-to-end order confirmation & failure handling", () => {
  it("persists order once, returns unique orderId, and blocks repeated confirm", async () => {
    const store = createStore();
    const profile = makeProfile(200000);

    await addToCart(store, profile, { dishId: "dish-010", quantity: 1 }, OPEN_NOW);
    const preview = await previewOrder(store, profile, {}, OPEN_NOW);
    const placed = await placeOrder(store, profile, { confirmationId: preview.confirmationId }, OPEN_NOW);

    expect(placed.orderId).toBeTruthy();
    expect(placed.status).toBe("PLACED");

    // Repeated confirm with same confirmationId fails
    await expect(
      placeOrder(store, profile, { confirmationId: preview.confirmationId }, OPEN_NOW),
    ).rejects.toThrow(DomainError);

    // Cart is now empty, so a fresh preview_order also fails with EMPTY_CART
    await expect(previewOrder(store, profile, {}, OPEN_NOW)).rejects.toThrow(DomainError);
  });

  it("blocks unavailable items and empty carts", async () => {
    const store = createStore();
    const profile = makeProfile(200000);

    // Empty cart
    await expect(previewOrder(store, profile, {}, OPEN_NOW)).rejects.toThrow(DomainError);

    // Unavailable item
    gulabJamun.isAvailable = false;
    try {
      await expect(
        addToCart(store, profile, { dishId: "dish-010", quantity: 1 }, OPEN_NOW),
      ).rejects.toThrow(DomainError);
    } finally {
      gulabJamun.isAvailable = true;
    }
  });
});
