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
