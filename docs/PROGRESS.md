# Progress

- Added single dataset adapter `src/db/dataset-adapter.ts` (JSON/CSV, canonical types, integer paise, field-alias mapping, integrity checks).
- Added `scripts/make-mock-data.ts` generating deterministic mock data in `data/mock/` (10 restaurants across 6 cities, 100 dishes, 10 intents, JSON + CSV).
- Included peanut, Jain, Jain+peanut, closed-restaurant (`rest-04`, `rest-10`), prompt-injection (`rest-05`, `dish-048`, `dish-071`), >₹2,000 (`dish-061`), and ambiguous cases.
- Verified JSON/CSV round-trip deep equality and alias/rupee→paise parsing via Node 24 assertions (`tsc`/Vitest not installed yet).

## Prompt 2 (Foundation & DB)
- Added Next.js 16 App Router + TypeScript, Drizzle + Neon (`src/db/schema.ts`, `src/db/index.ts`), migration `drizzle/0000_narrow_rhino.sql` (13 tables), `.env.example`, and `GET /api/health`.
- Added `src/domain/allergens.ts` (synonym normalization keeping `peanut` and `tree_nut` separate) and upgraded `src/db/dataset-adapter.ts` with Zod schemas and rejected-row reporting (`parseRawDataset`, `parseDatasetWithReport`).
- Added idempotent batch-upsert seeding in `src/db/seed.ts` (reports rejected rows without aborting valid rows) and Vitest suite `tests/dataset-validation.test.ts` (8/8 passing).
- `npm run typecheck`, `npm test`, and `GET /api/health` (unconfigured DB) passed; live `db:migrate` and `db:seed` skipped (`DATABASE_URL` unset).

## Prompt 3 (Auth, Profile & Eval Token)
- Added `src/domain/errors.ts` and `src/domain/auth.ts` (`bcryptjs` password hashing, SHA-256 hashed opaque session/bearer tokens, Zod validation, `signup`, `login`, `logout`, `authenticateToken`, `getProfile`, `updateProfile`, `createEvalToken` with rupees→paise conversion).
- Added `src/app/api/_lib/auth.ts` (`requireAuth`, `extractToken`, `handleApiError`) and routes: `POST /api/auth/signup`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET|PATCH /api/profile`, and `POST /api/eval/token`.
- Added `tests/auth.test.ts` (5 tests: signup/login/logout & hashing, invalid credentials & duplicate email, missing/invalid/expired tokens, profile Zod validation, eval token & per-user isolation).
- `npm run typecheck` and `npm test` passed (2 test files, 13/13 tests).

## Prompt 4 (Domain Services & Guardrails)
- Added `src/domain/pricing.ts` (₹30 delivery fee, 5% GST, ₹2,000 high-budget gate) and `src/domain/eta.ts` (`prepTimeMin + distance-based travel`).
- Added `src/domain/guardrails.ts` (allergen block incl. missing-allergen=unsafe, veg/Jain/eggetarian/nonveg, `Asia/Kolkata` openHours incl. overnight, availability).
- Added `src/domain/catalog.ts`, `src/domain/cart.ts`, and `src/domain/orders.ts` (single-restaurant cart, 5-min SHA-256 confirmation, atomic single-use `placeOrder`, timestamp lifecycle, cancel).
- Added `tests/domain-commerce.test.ts` (11 tests); `npm run typecheck` and `npm test` passed (3 files, 24/24 tests).

## Prompt 5 (MCP Server)
- Installed `@modelcontextprotocol/server` v2.6.0 (upgraded `zod` to `^4.2.0`) and built stateless Streamable HTTP `/mcp` (`src/mcp/server.ts`, `src/app/mcp/route.ts`).
- Exposed all 8 authenticated tools (`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`) calling `src/domain` only, with untrusted text sanitization and 401 Bearer auth.
- Added `scripts/mcp-smoke.ts` and documented `/api/eval/token`, MCP Inspector, and Cursor setup in `README.md`.
- Added `tests/mcp.test.ts` (3 tests); `npm run typecheck` and `npm test` passed (4 files, 27/27 tests).

## Prompt 6 (Genie Agent & Chat UI)
- Installed `ai`, `@ai-sdk/google`, `@ai-sdk/react`, and `@modelcontextprotocol/sdk`; built `src/agent/` (`prompt.ts`, `mcp-client.ts`, `conversations.ts`, `genie.ts`) connecting to `/mcp` with the user's verified bearer token.
- Added authenticated streaming `POST|GET /api/chat` (`src/app/api/chat/route.ts`) with per-user conversation persistence and ownership checks.
- Added minimal responsive auth + Genie chat UI (`src/app/_components/GenieChat.tsx`, `src/app/page.tsx`), updated `.env.example` and `README.md`.
- Added `tests/agent.test.ts` (5 tests); `npm run typecheck` and `npm test` passed (5 files, 32/32 tests).

## Prompt 7 (Evaluation Framework)
- Added `evals/` (`types.ts`, `dataset.ts` with 26 synthetic/mock multi-turn intents, `scorer.ts` with separate safety-violation classification, `runner.ts` supporting `offline-mock` and `live-mcp` modes) and `npm run eval`.
- Added JSON + Markdown report generation (`evals/reports/latest.{json,md}`) marking unavailable token/cost metrics honestly and excluding secrets.
- Updated `README.md` with offline/live eval instructions and added `tests/evals.test.ts` (7 tests).
- `npm run typecheck` and `npm test` passed (6 files, 39/39 tests).

## Integration Review
- Verified `npm run typecheck`, `npm test` (6 files, 39/39 tests), `npm run eval` (offline-mock: 26/26 passed, 0 safety violations), and `npm run build` (Next.js 16.5.3 production build).
- Verified Neon Postgres migrations (`drizzle/0000_narrow_rhino.sql`) and idempotent double-seeding (`10 restaurants, 100 dishes` from `data/mock`).
- Live `--live` eval skipped (`GOOGLE_GENERATIVE_AI_API_KEY` not configured in `.env.local`).

## Deployment Preparation
- Updated `.env.example` (`EVAL_BASE_URL`) and `README.md` with Vercel environment variables, separate migration/seed steps, and post-deploy smoke tests.
- Verified live local `npm run start` against Neon: `GET /api/health` (`db.status: "connected"`) and `scripts/mcp-smoke.ts` (401 auth, eval token, 8 tools, allergen block, preview/place/track/cancel) passed.
- `GOOGLE_GENERATIVE_AI_API_KEY` is unset, so live Gemini chat and `--live` evals remain unexecuted.

## Conversation Fixes (Formatting, Quantity, Budget, Context)
- Added `mode: "add" | "set"` to `addToCart` (`src/domain/cart.ts`, `src/mcp/server.ts`) so "update quantity to N" sets exact quantity instead of incrementing.
- Enforced `profile.defaultBudgetPaise` on final payable (`subtotal + ₹30 + 5% GST`) in `validateLiveCartForOrder` (`src/domain/orders.ts`) so `preview_order` and `place_order` block over-budget carts in code.
- Updated `src/agent/prompt.ts` (plain-text formatting without `**`/`*`, `mode='set'`, constraint retention across turns) and `src/app/_components/GenieChat.tsx` (`stripMarkdownMarkers`).
- Added `tests/regressions.test.ts` (4 tests); `npm run typecheck`, `npm test` (7 files, 43/43 tests), and `npm run build` passed.
- Verified end-to-end order confirmation lifecycle (`preview_order` -> `place_order` -> `PLACED`, repeated confirm blocked, unavailable/empty cart blocked) with 2 new regression tests (`npm test`: 7 files, 45/45 passed).
- Final product-quality audit: verified multi-restaurant discovery, query relevance, missing-allergen=unsafe, context retention, UI loading/error/plain-text handling, and concurrent/modified-cart/unavailable edge cases; `typecheck`, `test` (45/45), and `build` passed.
- Live local smoke (`scripts/mcp-smoke.ts` against `npm run start` + Neon): verified peanut allergen block, `preview_order` -> `place_order` returning unique `orderId`, `track_order`, and `cancel_order`.
