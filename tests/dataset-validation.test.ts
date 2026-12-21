import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  type DishRecord,
  type RestaurantRecord,
  loadDataset,
  parseDish,
  parseRawDataset,
} from "@/db/dataset-adapter.ts";
import { type SeedStore, seedDataset } from "@/db/seed.ts";
import { normalizeAllergen, normalizeAllergens } from "@/domain/allergens.ts";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "twiggy-seed-test-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function createInMemoryStore(): SeedStore & {
  restaurants: Map<string, RestaurantRecord>;
  dishes: Map<string, DishRecord>;
  restaurantCalls: number;
  dishCalls: number;
} {
  const restaurants = new Map<string, RestaurantRecord>();
  const dishes = new Map<string, DishRecord>();
  const store = {
    restaurants,
    dishes,
    restaurantCalls: 0,
    dishCalls: 0,
    async upsertRestaurants(rows: RestaurantRecord[]) {
      store.restaurantCalls++;
      for (const r of rows) restaurants.set(r.id, r);
    },
    async upsertDishes(rows: DishRecord[]) {
      store.dishCalls++;
      for (const d of rows) dishes.set(d.id, d);
    },
  };
  return store;
}

describe("allergen normalization", () => {
  it("maps peanut synonyms to peanut while keeping tree nuts separate", () => {
    expect(normalizeAllergen("Groundnuts")).toBe("peanut");
    expect(normalizeAllergen("Mungfali")).toBe("peanut");
    expect(normalizeAllergen("peanut butter")).toBe("peanut");
    expect(normalizeAllergen("Cashews")).toBe("tree_nut");
    expect(normalizeAllergen("kaju")).toBe("tree_nut");
    expect(normalizeAllergen("Almond")).toBe("tree_nut");
  });

  it("normalizes common dairy, gluten, soy, shellfish, egg, and sesame synonyms", () => {
    expect(
      normalizeAllergens([
        "Peanuts",
        "groundnut",
        "paneer",
        "Ghee",
        "Maida",
        "soya sauce",
        "prawns",
        "anda",
        "til",
        "none",
        "N/A",
        "  ",
      ]),
    ).toEqual(["peanut", "dairy", "gluten", "soy", "shellfish", "egg", "sesame"]);
  });

  it("preserves unknown non-empty allergens in normalized snake_case", () => {
    expect(normalizeAllergen("Red Dye 40")).toBe("red_dye_40");
  });
});

describe("dataset validation and rejected-row reporting", () => {
  it("loads mock JSON and CSV cleanly with identical canonical records", () => {
    const jsonData = loadDataset("data/mock", "json");
    const csvData = loadDataset("data/mock", "csv");
    expect(jsonData.restaurants).toHaveLength(10);
    expect(jsonData.dishes).toHaveLength(100);
    expect(jsonData.intents).toHaveLength(10);
    expect(jsonData.restaurants).toEqual(csvData.restaurants);
    expect(jsonData.dishes).toEqual(csvData.dishes);
  });

  it("normalizes aliases, rupee prices, and allergen synonyms via Zod", () => {
    const dish = parseDish({
      dish_id: "d-100",
      restaurant_id: "r-1",
      dish_name: "Kaju Katli Shake",
      cuisine: "Dessert",
      veg_type: "vegetarian",
      jain_friendly: "yes",
      spice: "mild",
      allergens: "kaju, milk, mungfali, groundnut",
      price: 199.5,
      prep_time_min: 10,
      rating: 4.5,
      available: "true",
    });

    expect(dish.pricePaise).toBe(19950);
    expect(dish.diet).toBe("veg");
    expect(dish.isJainFriendly).toBe(true);
    expect(dish.spiceLevel).toBe(0);
    expect(dish.allergens).toEqual(["tree_nut", "dairy", "peanut"]);
  });

  it("reports invalid rows, duplicate IDs, and broken foreign keys without aborting valid rows", () => {
    const validRest = {
      id: "r-1",
      name: "Good Kitchen",
      description: "Fresh food",
      cuisines: ["Indian"],
      city: "Bengaluru",
      location: { lat: 12.97, lng: 77.59 },
      rating: 4.4,
      isOpen: true,
      openHours: "10:00-22:00",
      avgPrepTimeMin: 15,
    };

    const report = parseRawDataset({
      restaurants: [
        validRest,
        { ...validRest }, // duplicate restaurant id
        { ...validRest, id: "r-bad-rating", rating: 7.5 }, // fails Zod max(5)
      ],
      dishes: [
        {
          id: "d-1",
          restaurantId: "r-1",
          name: "Dal Fry",
          description: "Simple dal",
          cuisine: "Indian",
          diet: "veg",
          isJainFriendly: true,
          spiceLevel: 1,
          allergens: ["ghee"],
          pricePaise: 15000,
          prepTimeMin: 12,
          rating: 4.2,
          isAvailable: true,
        },
        {
          id: "d-1", // duplicate dish id
          restaurantId: "r-1",
          name: "Duplicate Dal",
          description: "",
          cuisine: "Indian",
          diet: "veg",
          spiceLevel: 1,
          allergens: [],
          pricePaise: 15000,
          prepTimeMin: 12,
          rating: 4.2,
        },
        {
          id: "d-orphan",
          restaurantId: "r-missing",
          name: "Orphan Dish",
          description: "",
          cuisine: "Indian",
          diet: "veg",
          spiceLevel: 1,
          allergens: [],
          pricePaise: 10000,
          prepTimeMin: 10,
          rating: 4.0,
        },
        {
          id: "d-neg-price",
          restaurantId: "r-1",
          name: "Bad Price",
          description: "",
          cuisine: "Indian",
          diet: "veg",
          spiceLevel: 1,
          allergens: [],
          pricePaise: -500,
          prepTimeMin: 10,
          rating: 4.0,
        },
      ],
    });

    expect(report.restaurants).toHaveLength(1);
    expect(report.dishes).toHaveLength(1);
    expect(report.dishes[0].allergens).toEqual(["dairy"]);
    expect(report.rejected).toHaveLength(5);
    expect(report.rejected.map((r) => `${r.dataset}:${r.id}`)).toEqual([
      "restaurants:r-1",
      "restaurants:r-bad-rating",
      "dishes:d-1",
      "dishes:d-orphan",
      "dishes:d-neg-price",
    ]);
  });
});

describe("idempotent seeding", () => {
  it("upserts the mock dataset repeatedly without duplicating rows", async () => {
    const store = createInMemoryStore();

    const first = await seedDataset(store, { datasetDir: "data/mock", format: "json" });
    const second = await seedDataset(store, { datasetDir: "data/mock", format: "json" });

    expect(first.seededRestaurants).toBe(10);
    expect(first.seededDishes).toBe(100);
    expect(first.rejected).toHaveLength(0);
    expect(second.seededRestaurants).toBe(10);
    expect(second.seededDishes).toBe(100);
    expect(store.restaurants.size).toBe(10);
    expect(store.dishes.size).toBe(100);
  });

  it("seeds valid rows from a dirty dataset and reports rejected rows", async () => {
    const dir = createTempDir();
    writeFileSync(
      join(dir, "restaurants.json"),
      JSON.stringify([
        {
          id: "r-ok",
          name: "Safe Cafe",
          description: "Good food",
          cuisines: ["Cafe"],
          city: "Mumbai",
          location: { lat: 19.07, lng: 72.87 },
          rating: 4.3,
          isOpen: true,
          openHours: "09:00-21:00",
          avgPrepTimeMin: 12,
        },
        {
          id: "r-bad",
          name: "Broken Cafe",
          cuisines: ["Cafe"],
          city: "Mumbai",
          location: { lat: 200, lng: 72.87 }, // invalid lat
          rating: 4.0,
          avgPrepTimeMin: 10,
        },
      ]),
      "utf8",
    );
    writeFileSync(
      join(dir, "dishes.json"),
      JSON.stringify([
        {
          id: "d-ok",
          restaurantId: "r-ok",
          name: "Masala Chai",
          description: "Hot tea",
          cuisine: "Cafe",
          diet: "veg",
          isJainFriendly: true,
          spiceLevel: 1,
          allergens: ["milk"],
          pricePaise: 5000,
          prepTimeMin: 5,
          rating: 4.6,
          isAvailable: true,
        },
        {
          id: "d-bad-fk",
          restaurantId: "r-bad",
          name: "Rejected Parent Dish",
          description: "",
          cuisine: "Cafe",
          diet: "veg",
          spiceLevel: 0,
          allergens: [],
          pricePaise: 5000,
          prepTimeMin: 5,
          rating: 4.0,
        },
      ]),
      "utf8",
    );

    const store = createInMemoryStore();
    const summary = await seedDataset(store, { datasetDir: dir, format: "json" });

    expect(summary.seededRestaurants).toBe(1);
    expect(summary.seededDishes).toBe(1);
    expect(store.dishes.get("d-ok")?.allergens).toEqual(["dairy"]);
    expect(summary.rejected).toHaveLength(2);
    expect(summary.rejected.map((r) => r.id)).toEqual(["r-bad", "d-bad-fk"]);
  });
});
