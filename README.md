# Twiggy Genie

AI-native food ordering over MCP (Model Context Protocol), built with Next.js App Router, TypeScript, Neon Postgres + Drizzle, Zod, and `@modelcontextprotocol/server` v2.

## Local Setup & Environment Variables

1. Copy `.env.example` to `.env.local`:
   - `DATABASE_URL` / `DATABASE_URL_UNPOOLED`: Neon Postgres connection strings.
   - `GOOGLE_GENERATIVE_AI_API_KEY`: Server-side Gemini API key for Twiggy Genie (`/api/chat`).
   - `GENIE_MODEL`: Optional model override (default: `gemini-2.5-flash`).
   - `DATASET_DIR`: Dataset directory (default: `data/mock`).
2. Run migrations and seed:
   ```bash
   npm run db:migrate && npm run db:seed
   ```
3. Start the app:
   ```bash
   npm run dev
   ```
   Open `http://localhost:3000` to sign up/sign in and chat with Twiggy Genie.

## Getting a Test Bearer Token

```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":500}'
```

Response:
```json
{ "token": "<bearer-token>" }
```

## MCP Endpoint (`/mcp`)

- Transport: **Streamable HTTP (stateless)**
- Auth: `Authorization: Bearer <token>`
- Tools: `search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`

### MCP Inspector Setup

```bash
npx @modelcontextprotocol/inspector
```
1. Select **Streamable HTTP** transport.
2. URL: `http://localhost:3000/mcp`
3. Add header: `Authorization: Bearer <token>`
4. Click **Connect** and run **List Tools**.

### Cursor Setup

Add to `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "url": "http://localhost:3000/mcp",
      "headers": {
        "Authorization": "Bearer <token>"
      }
    }
  }
}
```

## Smoke Test

```bash
BASE_URL=http://localhost:3000 npx tsx scripts/mcp-smoke.ts
```

## Evaluations

- **Offline mock eval** (no paid LLM calls):
  ```bash
  npm run eval
  ```
- **Live MCP + Gemini eval** (requires `DATABASE_URL`, `GOOGLE_GENERATIVE_AI_API_KEY`, and running server at `EVAL_BASE_URL` default `http://localhost:3000`):
  ```bash
  npm run eval -- --live
  ```
- Reports are written to `evals/reports/latest.json` and `evals/reports/latest.md`. Safety violations are reported separately from task failures, and unavailable metrics (such as token usage/cost when not provided) are marked `unavailable`.

## Vercel Deployment

1. **Database setup (run once, separate from app startup)**:
   ```bash
   npm run db:migrate
   npm run db:seed
   ```
2. **Configure Vercel Environment Variables** (Project Settings → Environment Variables):
   - `DATABASE_URL` (Neon pooled connection string)
   - `DATABASE_URL_UNPOOLED` (Neon direct connection string)
   - `GOOGLE_GENERATIVE_AI_API_KEY` (server-side Gemini key)
   - `GENIE_MODEL` (optional, default `gemini-2.5-flash`)
   - `DATASET_DIR` (`data/mock` or `data` when official dataset arrives)
   - `NEXT_PUBLIC_APP_URL` (`https://<your-app>.vercel.app`)
   - `EVAL_BASE_URL` (`https://<your-app>.vercel.app`, for remote evals)
3. **Deploy**: Connect the repository to Vercel (`next build` / `next start` with stateless `/mcp` Streamable HTTP and Neon HTTP serverless driver).
4. **Post-deployment smoke tests**:
   - `curl https://<your-app>.vercel.app/api/health` → expect `200` with `db.status: "connected"`.
   - `BASE_URL=https://<your-app>.vercel.app npx tsx scripts/mcp-smoke.ts` → verifies 401 auth, `/api/eval/token`, all 8 MCP tools, allergen block, confirmation flow, and order cancel.
