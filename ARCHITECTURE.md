# Twiggy Genie — Architecture

Twiggy Genie is a single Next.js App Router + TypeScript application that exposes a commerce backend, a stateless Streamable HTTP MCP server (`/mcp`), and a Gemini-powered conversational agent (`Genie`).

## 1. High-Level Architecture

```
Browser UI (src/app/page.tsx, GenieChat.tsx)
   │  POST /api/chat (httpOnly session cookie)
   ▼
Genie Agent (src/agent/genie.ts, prompt.ts, mcp-client.ts)
   │  StreamableHTTPClientTransport + Bearer token
   ▼
MCP Server (src/app/mcp/route.ts -> src/mcp/server.ts)
   │  8 authenticated tools (Zod-validated, no userId in input)
   ▼
Domain Layer (src/domain/*)  ◄── REST API (src/app/api/*)
   │  auth, catalog, cart, orders, guardrails, pricing, eta, allergens
   ▼
Neon Postgres + Drizzle ORM (src/db/schema.ts, src/db/index.ts)
```

- **Single source of truth**: All business rules live in `src/domain/*`. REST endpoints, `/mcp` tools, and the Genie agent all call the same domain functions.
- **Identity & isolation**: `userId` is never accepted from tool inputs or request bodies; it is derived exclusively from verified session cookies or `Authorization: Bearer <token>` headers hashed with SHA-256 in `auth_sessions`.

## 2. Core Modules

- `src/domain/`
  - `auth.ts`: `bcryptjs` password hashing, SHA-256 opaque session/bearer tokens, profile management, and `POST /api/eval/token` (converts rupee budget to integer paise).
  - `allergens.ts`: Canonical allergen normalization (e.g. `groundnut`/`mungfali` → `peanut`, `kaju`/`almond` → `tree_nut`, kept distinct).
  - `guardrails.ts`: Code-enforced checks for allergens (missing allergen data = unsafe), diets (`veg`, `jain`, `eggetarian`, `nonveg`), `Asia/Kolkata` opening hours (including overnight ranges), and dish availability.
  - `pricing.ts` & `eta.ts`: Centralized integer-paise pricing (`DELIVERY_FEE_PAISE = 3000`, `GST_RATE = 0.05`, `HIGH_BUDGET_THRESHOLD_PAISE = 200000`) and Haversine-based ETA (`prepTimeMin + max(8, ceil(distanceKm * 4))`).
  - `catalog.ts`, `cart.ts`, `orders.ts`: Restaurant/menu search, single-restaurant cart with `mode: "add" | "set"`, 5-minute SHA-256 `order_confirmations`, atomic single-use `place_order`, timestamp-based order lifecycle, and cancellation.
- `src/db/`
  - `schema.ts`: 13 PostgreSQL tables (`users`, `user_profiles`, `auth_sessions`, `restaurants`, `dishes`, `carts`, `cart_items`, `order_confirmations`, `orders`, `order_items`, `order_events`, `conversations`, `messages`).
  - `dataset-adapter.ts` & `seed.ts`: Single Zod-validated JSON/CSV adapter with rejected-row reporting and idempotent chunked upserts.
- `src/mcp/server.ts`
  - Stateless `WebStandardStreamableHTTPServerTransport` exposing `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, and `cancel_order`, with `sanitizeUntrustedText` on restaurant/dish descriptions.
- `src/agent/`
  - `mcp-client.ts`, `genie.ts`, `prompt.ts`, `conversations.ts`: Connects to `/mcp` with the user's bearer token, streams responses via Vercel AI SDK (`streamText`), and persists per-user conversation history.
- `evals/`
  - `dataset.ts`, `scorer.ts`, `runner.ts`: 26 synthetic multi-turn/adversarial intents, separate safety-violation classification, `offline-mock` and `live-mcp` modes, and JSON/Markdown reports (`evals/reports/latest.{json,md}`).

## 3. Confirmation & Safety Flow

1. `add_to_cart` enforces open restaurant, availability, diet, and allergen rules before persisting.
2. `preview_order` re-validates all guardrails, enforces `totalPaise <= profile.defaultBudgetPaise`, computes a SHA-256 `cartHash`, and issues a 5-minute `confirmationId` (`requiresHighBudgetAck = totalPaise > 200000`).
3. `place_order` atomically consumes `confirmationId` (`consumed_at IS NULL`), verifies `cartHash` and `confirmHighValue` (when required), creates the order, and clears the cart.
