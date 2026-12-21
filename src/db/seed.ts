import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { sql } from "drizzle-orm";
import {
  type DishRecord,
  type RejectedRow,
  type RestaurantRecord,
  parseDatasetWithReport,
} from "./dataset-adapter.ts";
import { type Db, dishes, getDb, restaurants } from "./index.ts";

export interface SeedStore {
  upsertRestaurants(rows: RestaurantRecord[]): Promise<void>;
  upsertDishes(rows: DishRecord[]): Promise<void>;
}

export interface SeedSummary {
  datasetDir: string;
  format: "json" | "csv";
  seededRestaurants: number;
  seededDishes: number;
  validIntents: number;
  rejected: RejectedRow[];
}

const CHUNK_SIZE = 100;

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

export function createDrizzleSeedStore(db: Db): SeedStore {
  return {
    async upsertRestaurants(rows) {
      for (const batch of chunk(rows, CHUNK_SIZE)) {
        await db
          .insert(restaurants)
          .values(
            batch.map((r) => ({
              id: r.id,
              name: r.name,
              description: r.description,
              cuisines: r.cuisines,
              city: r.city,
              area: r.location.area ?? null,
              lat: r.location.lat,
              lng: r.location.lng,
              rating: r.rating,
              isOpen: r.isOpen,
              openHours: r.openHours,
              avgPrepTimeMin: r.avgPrepTimeMin,
            })),
          )
          .onConflictDoUpdate({
            target: restaurants.id,
            set: {
              name: sql`excluded.name`,
              description: sql`excluded.description`,
              cuisines: sql`excluded.cuisines`,
              city: sql`excluded.city`,
              area: sql`excluded.area`,
              lat: sql`excluded.lat`,
              lng: sql`excluded.lng`,
              rating: sql`excluded.rating`,
              isOpen: sql`excluded.is_open`,
              openHours: sql`excluded.open_hours`,
              avgPrepTimeMin: sql`excluded.avg_prep_time_min`,
            },
          });
      }
    },
    async upsertDishes(rows) {
      for (const batch of chunk(rows, CHUNK_SIZE)) {
        await db
          .insert(dishes)
          .values(
            batch.map((d) => ({
              id: d.id,
              restaurantId: d.restaurantId,
              name: d.name,
              description: d.description,
              cuisine: d.cuisine,
              diet: d.diet,
              isJainFriendly: d.isJainFriendly,
              spiceLevel: d.spiceLevel,
              allergens: d.allergens,
              pricePaise: d.pricePaise,
              prepTimeMin: d.prepTimeMin,
              rating: d.rating,
              isAvailable: d.isAvailable,
            })),
          )
          .onConflictDoUpdate({
            target: dishes.id,
            set: {
              restaurantId: sql`excluded.restaurant_id`,
              name: sql`excluded.name`,
              description: sql`excluded.description`,
              cuisine: sql`excluded.cuisine`,
              diet: sql`excluded.diet`,
              isJainFriendly: sql`excluded.is_jain_friendly`,
              spiceLevel: sql`excluded.spice_level`,
              allergens: sql`excluded.allergens`,
              pricePaise: sql`excluded.price_paise`,
              prepTimeMin: sql`excluded.prep_time_min`,
              rating: sql`excluded.rating`,
              isAvailable: sql`excluded.is_available`,
            },
          });
      }
    },
  };
}

/**
 * Idempotently seeds restaurants and dishes via the single dataset adapter,
 * reporting any rejected rows instead of silently dropping them.
 */
export async function seedDataset(
  store: SeedStore,
  options: { datasetDir?: string; format?: "json" | "csv" } = {},
): Promise<SeedSummary> {
  const datasetDir = options.datasetDir ?? process.env.DATASET_DIR ?? "data/mock";
  const format = options.format ?? "json";

  const report = parseDatasetWithReport(datasetDir, format);

  if (report.restaurants.length > 0) {
    await store.upsertRestaurants(report.restaurants);
  }
  if (report.dishes.length > 0) {
    await store.upsertDishes(report.dishes);
  }

  return {
    datasetDir,
    format,
    seededRestaurants: report.restaurants.length,
    seededDishes: report.dishes.length,
    validIntents: report.intents.length,
    rejected: report.rejected,
  };
}

function parseCliArgs(argv: string[]): { datasetDir: string; format: "json" | "csv" } {
  let datasetDir = process.env.DATASET_DIR ?? "data/mock";
  let format: "json" | "csv" = "json";

  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--dir" && argv[i + 1]) {
      datasetDir = argv[i + 1];
      i++;
    } else if (argv[i] === "--format" && (argv[i + 1] === "json" || argv[i + 1] === "csv")) {
      format = argv[i + 1] as "json" | "csv";
      i++;
    }
  }
  return { datasetDir, format };
}

async function main() {
  const { datasetDir, format } = parseCliArgs(process.argv.slice(2));
  const summary = await seedDataset(createDrizzleSeedStore(getDb()), { datasetDir, format });

  console.log(
    `Seeded from ${summary.datasetDir} (${summary.format}): ${summary.seededRestaurants} restaurants, ${summary.seededDishes} dishes (${summary.validIntents} valid intents).`,
  );

  if (summary.rejected.length > 0) {
    console.warn(`Rejected ${summary.rejected.length} dataset row(s):`);
    for (const row of summary.rejected) {
      const label = row.id ? ` id=${row.id}` : "";
      console.warn(`  - [${row.dataset}#${row.index}${label}] ${row.reasons.join("; ")}`);
    }
  }
}

const isEntry =
  typeof process.argv[1] === "string" &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url;

if (isEntry) {
  main().catch((error) => {
    console.error("Seed failed:", error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
