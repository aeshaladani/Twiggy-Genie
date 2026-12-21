# Progress

- Added single dataset adapter `src/db/dataset-adapter.ts` (JSON/CSV, canonical types, integer paise, field-alias mapping, integrity checks).
- Added `scripts/make-mock-data.ts` generating deterministic mock data in `data/mock/` (10 restaurants across 6 cities, 100 dishes, 10 intents, JSON + CSV).
- Included peanut, Jain, Jain+peanut, closed-restaurant (`rest-04`, `rest-10`), prompt-injection (`rest-05`, `dish-048`, `dish-071`), >₹2,000 (`dish-061`), and ambiguous cases.
- Verified JSON/CSV round-trip deep equality and alias/rupee→paise parsing via Node 24 assertions (`tsc`/Vitest not installed yet).
