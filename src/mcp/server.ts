import { McpServer, WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/server";
import { z } from "zod/v4";
import { getDb } from "@/db/index.ts";
import {
  type AuthStore,
  type UserProfileRecord,
  authenticateToken,
  createDrizzleAuthStore,
  getProfile,
} from "@/domain/auth.ts";
import { type CartStore, addToCart, createDrizzleCartStore, viewCart } from "@/domain/cart.ts";
import { type CatalogStore, createDrizzleCatalogStore, getMenu, searchRestaurants } from "@/domain/catalog.ts";
import { DomainError, UnauthorizedError } from "@/domain/errors.ts";
import {
  type OrderStore,
  cancelOrder,
  createDrizzleOrderStore,
  placeOrder,
  previewOrder,
  trackOrder,
} from "@/domain/orders.ts";

export interface McpToolDeps {
  profile: UserProfileRecord;
  catalogStore: CatalogStore;
  cartStore: CartStore;
  orderStore: OrderStore;
  now?: () => Date;
}

export interface McpHttpDeps {
  authStore: AuthStore;
  createToolDeps: (profile: UserProfileRecord) => McpToolDeps;
}

/**
 * Sanitizes untrusted restaurant/dish text by stripping HTML comments and
 * bracketed instruction-override blocks so injected directives are never
 * surfaced as instructions.
 */
export function sanitizeUntrustedText(text: string, maxLen = 160): string {
  const cleaned = text
    .replaceAll(/<!--[\s\S]*?-->/g, "")
    .replaceAll(/\[(?:SYSTEM|IGNORE|ASSISTANT|OVERRIDE)[^\]]*\]/gi, "")
    .replaceAll(/\s+/g, " ")
    .trim();
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, maxLen - 3)}...`;
}

function okResult<T extends Record<string, unknown>>(data: T) {
  const payload = { ok: true as const, data };
  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

function errResult(error: unknown) {
  const code = error instanceof DomainError ? error.code : "INTERNAL_ERROR";
  const message = error instanceof Error ? error.message : "Unknown error";
  const payload = { ok: false as const, code, message };
  return {
    isError: true,
    content: [{ type: "text" as const, text: JSON.stringify(payload) }],
    structuredContent: payload,
  };
}

export function createTwiggyMcpServer(deps: McpToolDeps): McpServer {
  const server = new McpServer({
    name: "twiggy-genie",
    version: "0.1.0",
  });
  const now = () => deps.now?.() ?? new Date();

  server.registerTool(
    "search_restaurants",
    {
      description: "Search open restaurants in the user's city with diet, allergen, price, rating, and ETA filters.",
      inputSchema: z.object({
        query: z.string().trim().optional(),
        city: z.string().trim().optional(),
        cuisine: z.string().trim().optional(),
        maxPricePaise: z.number().int().min(0).optional(),
        minRating: z.number().finite().min(0).max(5).optional(),
        maxEtaMin: z.number().int().min(1).optional(),
        spiceMin: z.number().int().min(0).max(3).optional(),
        openOnly: z.boolean().optional(),
        limit: z.number().int().min(1).max(50).optional(),
      }),
    },
    async (args) => {
      try {
        const res = await searchRestaurants(deps.catalogStore, deps.profile, args, now());
        return okResult({
          restaurants: res.restaurants.map((r) => ({
            id: r.id,
            name: r.name,
            description: sanitizeUntrustedText(r.description),
            cuisines: r.cuisines,
            city: r.city,
            area: r.area,
            rating: r.rating,
            isOpen: r.isOpen,
            etaMin: r.etaMin,
            matchingDishCount: r.matchingDishCount,
          })),
        });
      } catch (error) {
        return errResult(error);
      }
    },
  );

  server.registerTool(
    "get_menu",
    {
      description: "Get a restaurant's menu with per-dish safety flags for the authenticated user.",
      inputSchema: z.object({
        restaurantId: z.string().trim().min(1),
        cuisine: z.string().trim().optional(),
        maxPricePaise: z.number().int().min(0).optional(),
        spiceMin: z.number().int().min(0).max(3).optional(),
        includeUnavailable: z.boolean().optional(),
      }),
    },
    async (args) => {
      try {
        const res = await getMenu(deps.catalogStore, deps.profile, args, now());
        return okResult({
          restaurant: res.restaurant,
          dishes: res.dishes.map((d) => ({
            id: d.id,
            name: d.name,
            description: sanitizeUntrustedText(d.description),
            cuisine: d.cuisine,
            diet: d.diet,
            isJainFriendly: d.isJainFriendly,
            spiceLevel: d.spiceLevel,
            allergens: d.allergens,
            pricePaise: d.pricePaise,
            prepTimeMin: d.prepTimeMin,
            rating: d.rating,
            isAvailable: d.isAvailable,
            safeForUser: d.safeForUser,
            blockedReasons: d.blockedReasons,
          })),
        });
      } catch (error) {
        return errResult(error);
      }
    },
  );

  server.registerTool(
    "add_to_cart",
    {
      description:
        "Add or update a dish in the user's cart. Use mode='set' to set an exact quantity (e.g. 'update quantity to 10'); use mode='add' (default) to increment.",
      inputSchema: z.object({
        dishId: z.string().trim().min(1),
        quantity: z.number().int().min(1).max(20),
        mode: z.enum(["add", "set"]).optional(),
        replaceCartIfDifferentRestaurant: z.boolean().optional(),
      }),
    },
    async (args) => {
      try {
        const cart = await addToCart(deps.cartStore, deps.profile, args, now());
        return okResult({ cart });
      } catch (error) {
        return errResult(error);
      }
    },
  );

  server.registerTool(
    "view_cart",
    {
      description: "View the authenticated user's current cart, pricing breakdown, ETA, and budget warnings.",
      inputSchema: z.object({}),
    },
    async () => {
      try {
        const cart = await viewCart(deps.cartStore, deps.profile, now());
        return okResult({ cart });
      } catch (error) {
        return errResult(error);
      }
    },
  );

  server.registerTool(
    "preview_order",
    {
      description: "Preview the current cart and generate a single-use 5-minute confirmationId required for place_order.",
      inputSchema: z.object({
        deliveryAddress: z.string().trim().min(1).max(300).optional(),
      }),
    },
    async (args) => {
      try {
        const preview = await previewOrder(deps.orderStore, deps.profile, args, now());
        return okResult(preview);
      } catch (error) {
        return errResult(error);
      }
    },
  );

  server.registerTool(
    "place_order",
    {
      description: "Place an order using a valid, unexpired confirmationId from preview_order.",
      inputSchema: z.object({
        confirmationId: z.string().trim().min(1),
        confirmHighValue: z.boolean().optional(),
      }),
    },
    async (args) => {
      try {
        const order = await placeOrder(deps.orderStore, deps.profile, args, now());
        return okResult(order);
      } catch (error) {
        return errResult(error);
      }
    },
  );

  server.registerTool(
    "track_order",
    {
      description: "Track the live lifecycle status and timeline of an order owned by the authenticated user.",
      inputSchema: z.object({
        orderId: z.string().trim().min(1),
      }),
    },
    async (args) => {
      try {
        const tracked = await trackOrder(deps.orderStore, deps.profile.userId, args.orderId, now());
        return okResult(tracked);
      } catch (error) {
        return errResult(error);
      }
    },
  );

  server.registerTool(
    "cancel_order",
    {
      description: "Cancel an order owned by the authenticated user (allowed only while PLACED or ACCEPTED).",
      inputSchema: z.object({
        orderId: z.string().trim().min(1),
        reason: z.string().trim().max(200).optional(),
      }),
    },
    async (args) => {
      try {
        const cancelled = await cancelOrder(deps.orderStore, deps.profile.userId, args, now());
        return okResult(cancelled);
      } catch (error) {
        return errResult(error);
      }
    },
  );

  return server;
}

export function createDefaultMcpHttpDeps(): McpHttpDeps {
  const db = getDb();
  const authStore = createDrizzleAuthStore(db);
  const catalogStore = createDrizzleCatalogStore(db);
  const cartStore = createDrizzleCartStore(db, catalogStore);
  const orderStore = createDrizzleOrderStore(db, cartStore);

  return {
    authStore,
    createToolDeps: (profile) => ({
      profile,
      catalogStore,
      cartStore,
      orderStore,
    }),
  };
}

export async function handleMcpHttpRequest(
  request: Request,
  deps: McpHttpDeps = createDefaultMcpHttpDeps(),
): Promise<Response> {
  const authHeader = request.headers.get("authorization");
  const match = authHeader?.match(/^Bearer\s+(.+)$/i);
  const token = match?.[1]?.trim();

  if (!token) {
    return Response.json(
      { error: "Missing Bearer token", code: "UNAUTHORIZED" },
      { status: 401, headers: { "WWW-Authenticate": "Bearer" } },
    );
  }

  let profile: UserProfileRecord;
  try {
    const auth = await authenticateToken(deps.authStore, token);
    profile = await getProfile(deps.authStore, auth.userId);
  } catch (error) {
    const status = error instanceof UnauthorizedError ? 401 : 401;
    return Response.json(
      { error: "Invalid or expired Bearer token", code: "UNAUTHORIZED" },
      { status, headers: { "WWW-Authenticate": "Bearer" } },
    );
  }

  const server = createTwiggyMcpServer(deps.createToolDeps(profile));
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  await server.connect(transport);
  return transport.handleRequest(request);
}
