import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import {
  type Db,
  orderConfirmations,
  orderEvents,
  orderItems,
  orders,
} from "@/db/index.ts";
import type { UserProfileRecord } from "./auth.ts";
import type { CartStore } from "./cart.ts";
import { ConflictError, DomainError, NotFoundError } from "./errors.ts";
import { calculateEtaMin } from "./eta.ts";
import { evaluateDishSafety, requiresHighBudgetConfirmation } from "./guardrails.ts";
import { calculateOrderPricing } from "./pricing.ts";

export const CONFIRMATION_TTL_MS = 5 * 60 * 1000; // 5 minutes

export type OrderStatus =
  | "PLACED"
  | "ACCEPTED"
  | "PREPARING"
  | "OUT_FOR_DELIVERY"
  | "DELIVERED"
  | "CANCELLED";

export interface OrderConfirmationRecord {
  id: string;
  userId: string;
  cartHash: string;
  restaurantId: string;
  subtotalPaise: number;
  deliveryFeePaise: number;
  taxPaise: number;
  totalPaise: number;
  requiresHighBudgetAck: boolean;
  highBudgetConfirmed: boolean;
  expiresAt: Date;
  consumedAt: Date | null;
  createdAt: Date;
}

export interface OrderRecord {
  id: string;
  userId: string;
  restaurantId: string;
  status: OrderStatus;
  subtotalPaise: number;
  deliveryFeePaise: number;
  taxPaise: number;
  totalPaise: number;
  etaMin: number;
  deliveryAddress: string;
  statusUpdatedAt: Date;
  createdAt: Date;
}

export interface OrderItemRecord {
  id: string;
  orderId: string;
  dishId: string;
  dishNameSnapshot: string;
  unitPricePaise: number;
  quantity: number;
}

export interface OrderEventRecord {
  id: string;
  orderId: string;
  status: OrderStatus;
  note: string;
  createdAt: Date;
}

export interface OrderStore extends CartStore {
  createConfirmation(input: {
    userId: string;
    cartHash: string;
    restaurantId: string;
    subtotalPaise: number;
    deliveryFeePaise: number;
    taxPaise: number;
    totalPaise: number;
    requiresHighBudgetAck: boolean;
    expiresAt: Date;
  }): Promise<OrderConfirmationRecord>;
  findConfirmationById(confirmationId: string, userId: string): Promise<OrderConfirmationRecord | null>;
  consumeConfirmationAtomically(
    confirmationId: string,
    userId: string,
    highBudgetConfirmed: boolean,
    consumedAt: Date,
  ): Promise<OrderConfirmationRecord | null>;
  createOrderWithItems(input: {
    userId: string;
    restaurantId: string;
    subtotalPaise: number;
    deliveryFeePaise: number;
    taxPaise: number;
    totalPaise: number;
    etaMin: number;
    deliveryAddress: string;
    items: Array<{ dishId: string; dishNameSnapshot: string; unitPricePaise: number; quantity: number }>;
    cartId: string;
    now: Date;
  }): Promise<OrderRecord>;
  findOrderById(orderId: string, userId: string): Promise<OrderRecord | null>;
  listOrderEvents(orderId: string): Promise<OrderEventRecord[]>;
  cancelOrderRecord(orderId: string, userId: string, reason: string, now: Date): Promise<OrderRecord | null>;
}

export function createDrizzleOrderStore(db: Db, cartStore: CartStore): OrderStore {
  return {
    ...cartStore,
    async createConfirmation(input) {
      const [row] = await db
        .insert(orderConfirmations)
        .values({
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
        })
        .returning();
      return row;
    },
    async findConfirmationById(confirmationId, userId) {
      const [row] = await db
        .select()
        .from(orderConfirmations)
        .where(
          and(
            eq(orderConfirmations.id, confirmationId),
            eq(orderConfirmations.userId, userId),
          ),
        )
        .limit(1);
      return row ?? null;
    },
    async consumeConfirmationAtomically(confirmationId, userId, highBudgetConfirmed, consumedAt) {
      const [row] = await db
        .update(orderConfirmations)
        .set({ consumedAt, highBudgetConfirmed })
        .where(
          and(
            eq(orderConfirmations.id, confirmationId),
            eq(orderConfirmations.userId, userId),
            isNull(orderConfirmations.consumedAt),
          ),
        )
        .returning();
      return row ?? null;
    },
    async createOrderWithItems(input) {
      const [order] = await db
        .insert(orders)
        .values({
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
        })
        .returning();

      await db.insert(orderItems).values(
        input.items.map((item) => ({
          orderId: order.id,
          dishId: item.dishId,
          dishNameSnapshot: item.dishNameSnapshot,
          unitPricePaise: item.unitPricePaise,
          quantity: item.quantity,
        })),
      );

      await db.insert(orderEvents).values({
        orderId: order.id,
        status: "PLACED",
        note: "Order placed",
        createdAt: input.now,
      });

      await cartStore.clearCartItems(input.cartId);
      return order;
    },
    async findOrderById(orderId, userId) {
      const [row] = await db
        .select()
        .from(orders)
        .where(and(eq(orders.id, orderId), eq(orders.userId, userId)))
        .limit(1);
      return row ?? null;
    },
    async listOrderEvents(orderId) {
      return db
        .select()
        .from(orderEvents)
        .where(eq(orderEvents.orderId, orderId))
        .orderBy(asc(orderEvents.createdAt));
    },
    async cancelOrderRecord(orderId, userId, reason, now) {
      const [updated] = await db
        .update(orders)
        .set({ status: "CANCELLED", statusUpdatedAt: now })
        .where(and(eq(orders.id, orderId), eq(orders.userId, userId)))
        .returning();
      if (!updated) return null;
      await db.insert(orderEvents).values({
        orderId,
        status: "CANCELLED",
        note: reason || "Cancelled by user",
        createdAt: now,
      });
      return updated;
    },
  };
}

export const previewOrderSchema = z.object({
  deliveryAddress: z.string().trim().min(1).max(300).optional(),
});

export const placeOrderSchema = z.object({
  confirmationId: z.string().trim().min(1),
  confirmHighValue: z.boolean().default(false),
});

export const cancelOrderSchema = z.object({
  orderId: z.string().trim().min(1),
  reason: z.string().trim().max(200).optional(),
});

export function computeCartHash(input: {
  restaurantId: string;
  items: ReadonlyArray<{ dishId: string; quantity: number; unitPricePaise: number }>;
  totalPaise: number;
  deliveryAddress: string;
}): string {
  const canonical = {
    restaurantId: input.restaurantId,
    deliveryAddress: input.deliveryAddress.trim(),
    totalPaise: input.totalPaise,
    items: [...input.items]
      .sort((a, b) => a.dishId.localeCompare(b.dishId))
      .map((i) => ({ dishId: i.dishId, quantity: i.quantity, unitPricePaise: i.unitPricePaise })),
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

async function validateLiveCartForOrder(
  store: OrderStore,
  profile: UserProfileRecord,
  deliveryAddressOverride: string | undefined,
  now: Date,
) {
  const cart = await store.getOrCreateCart(profile.userId);
  const cartRows = await store.listCartItems(cart.id);

  if (!cart.restaurantId || cartRows.length === 0) {
    throw new DomainError("EMPTY_CART", "Cart is empty", 400);
  }

  const restaurant = await store.findRestaurantById(cart.restaurantId);
  if (!restaurant) {
    throw new NotFoundError(`Restaurant "${cart.restaurantId}" not found`, "RESTAURANT_NOT_FOUND");
  }

  const items: Array<{
    dishId: string;
    dishNameSnapshot: string;
    unitPricePaise: number;
    quantity: number;
    prepTimeMin: number;
  }> = [];

  for (const row of cartRows) {
    const dish = await store.findDishById(row.dishId);
    if (!dish) {
      throw new NotFoundError(`Dish "${row.dishId}" not found`, "DISH_NOT_FOUND");
    }
    const safety = evaluateDishSafety(profile, restaurant, dish, now);
    if (!safety.allowed) {
      throw new DomainError(
        safety.reasons[0],
        `Dish "${dish.name}" failed safety check: ${safety.reasons.join(", ")}`,
        422,
      );
    }
    items.push({
      dishId: dish.id,
      dishNameSnapshot: dish.name,
      unitPricePaise: dish.pricePaise,
      quantity: row.quantity,
      prepTimeMin: dish.prepTimeMin,
    });
  }

  const pricing = calculateOrderPricing(items);
  if (profile.defaultBudgetPaise > 0 && pricing.totalPaise > profile.defaultBudgetPaise) {
    const totalRs = (pricing.totalPaise / 100).toFixed(2);
    const budgetRs = (profile.defaultBudgetPaise / 100).toFixed(2);
    throw new DomainError(
      "BUDGET_EXCEEDED",
      `Final payable ₹${totalRs} (including delivery fee and GST) exceeds your budget of ₹${budgetRs}. Please reduce quantities or remove items.`,
      422,
    );
  }
  const maxPrep = items.reduce((acc, i) => Math.max(acc, i.prepTimeMin), 0);
  const etaMin = calculateEtaMin(
    maxPrep,
    { lat: restaurant.lat, lng: restaurant.lng },
    { lat: profile.lat, lng: profile.lng },
  );
  const deliveryAddress = (deliveryAddressOverride ?? profile.address) || `${profile.city} Default Address`;

  const cartHash = computeCartHash({
    restaurantId: restaurant.id,
    items,
    totalPaise: pricing.totalPaise,
    deliveryAddress,
  });

  return {
    cartId: cart.id,
    restaurant,
    items,
    pricing,
    etaMin,
    deliveryAddress,
    cartHash,
  };
}

export async function previewOrder(
  store: OrderStore,
  profile: UserProfileRecord,
  rawInput: unknown = {},
  now: Date = new Date(),
) {
  const input = previewOrderSchema.parse(rawInput);
  const live = await validateLiveCartForOrder(store, profile, input.deliveryAddress, now);

  const requiresHighBudgetAck = requiresHighBudgetConfirmation(live.pricing.totalPaise);
  const expiresAt = new Date(now.getTime() + CONFIRMATION_TTL_MS);

  const confirmation = await store.createConfirmation({
    userId: profile.userId,
    cartHash: live.cartHash,
    restaurantId: live.restaurant.id,
    ...live.pricing,
    requiresHighBudgetAck,
    expiresAt,
  });

  const warnings: string[] = [];
  if (live.pricing.totalPaise > profile.defaultBudgetPaise) {
    warnings.push("OVER_BUDGET");
  }
  if (requiresHighBudgetAck) {
    warnings.push("HIGH_BUDGET_CONFIRMATION_REQUIRED");
  }

  return {
    confirmationId: confirmation.id,
    expiresAt: confirmation.expiresAt.toISOString(),
    restaurant: { id: live.restaurant.id, name: live.restaurant.name },
    items: live.items.map((i) => ({
      dishId: i.dishId,
      name: i.dishNameSnapshot,
      quantity: i.quantity,
      unitPricePaise: i.unitPricePaise,
    })),
    ...live.pricing,
    etaMin: live.etaMin,
    deliveryAddress: live.deliveryAddress,
    requiresHighBudgetAck,
    warnings,
  };
}

export async function placeOrder(
  store: OrderStore,
  profile: UserProfileRecord,
  rawInput: unknown,
  now: Date = new Date(),
) {
  const input = placeOrderSchema.parse(rawInput);
  const confirmation = await store.findConfirmationById(input.confirmationId, profile.userId);

  if (!confirmation) {
    throw new NotFoundError("Confirmation ID not found", "CONFIRMATION_NOT_FOUND");
  }
  if (confirmation.consumedAt !== null) {
    throw new ConflictError("Confirmation ID has already been used", "CONFIRMATION_ALREADY_USED");
  }
  if (confirmation.expiresAt <= now) {
    throw new DomainError("CONFIRMATION_EXPIRED", "Confirmation ID has expired", 410);
  }
  if (confirmation.requiresHighBudgetAck && !input.confirmHighValue) {
    throw new DomainError(
      "HIGH_BUDGET_CONFIRMATION_REQUIRED",
      "Orders above ₹2,000 require confirmHighValue=true",
      422,
    );
  }

  const live = await validateLiveCartForOrder(store, profile, undefined, now);
  if (live.cartHash !== confirmation.cartHash) {
    throw new ConflictError(
      "Cart or delivery details changed after preview. Please run preview_order again.",
      "CART_MODIFIED",
    );
  }

  // Atomic single-use consumption prevents concurrent double-placement
  const consumed = await store.consumeConfirmationAtomically(
    confirmation.id,
    profile.userId,
    input.confirmHighValue,
    now,
  );
  if (!consumed) {
    throw new ConflictError("Confirmation ID has already been used", "CONFIRMATION_ALREADY_USED");
  }

  const order = await store.createOrderWithItems({
    userId: profile.userId,
    restaurantId: live.restaurant.id,
    ...live.pricing,
    etaMin: live.etaMin,
    deliveryAddress: live.deliveryAddress,
    items: live.items.map((i) => ({
      dishId: i.dishId,
      dishNameSnapshot: i.dishNameSnapshot,
      unitPricePaise: i.unitPricePaise,
      quantity: i.quantity,
    })),
    cartId: live.cartId,
    now,
  });

  return {
    orderId: order.id,
    status: order.status,
    totalPaise: order.totalPaise,
    etaMin: order.etaMin,
    placedAt: order.createdAt.toISOString(),
  };
}

/**
 * Computes order lifecycle status from timestamps (`createdAt`, `etaMin`, `now`).
 */
export function computeOrderLifecycle(
  order: Pick<OrderRecord, "status" | "createdAt" | "etaMin">,
  now: Date = new Date(),
): OrderStatus {
  if (order.status === "CANCELLED") return "CANCELLED";

  const elapsedMin = Math.max(0, (now.getTime() - order.createdAt.getTime()) / 60000);
  const outForDeliveryAt = Math.max(10, order.etaMin - 5);

  if (elapsedMin >= order.etaMin) return "DELIVERED";
  if (elapsedMin >= outForDeliveryAt) return "OUT_FOR_DELIVERY";
  if (elapsedMin >= 5) return "PREPARING";
  if (elapsedMin >= 2) return "ACCEPTED";
  return "PLACED";
}

export async function trackOrder(
  store: OrderStore,
  userId: string,
  orderId: string,
  now: Date = new Date(),
) {
  const order = await store.findOrderById(orderId, userId);
  if (!order) {
    throw new NotFoundError(`Order "${orderId}" not found`, "ORDER_NOT_FOUND");
  }
  const restaurant = await store.findRestaurantById(order.restaurantId);
  const events = await store.listOrderEvents(order.id);
  const status = computeOrderLifecycle(order, now);

  return {
    orderId: order.id,
    status,
    etaMin: order.etaMin,
    restaurantName: restaurant?.name ?? order.restaurantId,
    totalPaise: order.totalPaise,
    timeline: events.map((e) => ({
      status: e.status,
      note: e.note,
      at: e.createdAt.toISOString(),
    })),
  };
}

export async function cancelOrder(
  store: OrderStore,
  userId: string,
  rawInput: unknown,
  now: Date = new Date(),
) {
  const input = cancelOrderSchema.parse(rawInput);
  const order = await store.findOrderById(input.orderId, userId);
  if (!order) {
    throw new NotFoundError(`Order "${input.orderId}" not found`, "ORDER_NOT_FOUND");
  }

  const currentStatus = computeOrderLifecycle(order, now);
  if (currentStatus !== "PLACED" && currentStatus !== "ACCEPTED") {
    throw new ConflictError(
      `Order cannot be cancelled once it is ${currentStatus}`,
      "CANNOT_CANCEL",
    );
  }

  const cancelled = await store.cancelOrderRecord(
    order.id,
    userId,
    input.reason ?? "Cancelled by user",
    now,
  );
  if (!cancelled) {
    throw new NotFoundError(`Order "${input.orderId}" not found`, "ORDER_NOT_FOUND");
  }

  return {
    orderId: cancelled.id,
    status: "CANCELLED" as const,
    cancelledAt: now.toISOString(),
  };
}
