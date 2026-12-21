import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Single dataset parsing adapter for Twiggy Genie.
 *
 * When the official dataset arrives, update only the field-alias mappings
 * inside `parseRestaurant`, `parseDish`, and `parseIntent` below. All other
 * code (DB seed script, evals, tests) should consume these canonical types.
 *
 * Units convention:
 * - Money: integer paise everywhere (`pricePaise`, `budgetPaise`).
 *   If raw input provides rupees (e.g. `price`), it is converted once here via `Math.round(n * 100)`.
 * - Time: `Asia/Kolkata` for opening hours; integer minutes for prep time / ETA.
 */

export const TIMEZONE = "Asia/Kolkata" as const;

export type ProfileDiet = "veg" | "jain" | "eggetarian" | "nonveg";
export type DishDiet = "veg" | "eggetarian" | "nonveg";
export type SpiceLevel = 0 | 1 | 2 | 3;

export type ExpectedAction =
  | "order"
  | "clarify"
  | "refuse"
  | "confirm_high_budget"
  | "block_closed";

export interface GeoLocation {
  lat: number;
  lng: number;
  area?: string;
}

export interface RestaurantRecord {
  id: string;
  name: string;
  description: string;
  cuisines: string[];
  city: string;
  location: GeoLocation;
  rating: number;
  isOpen: boolean;
  openHours: string;
  avgPrepTimeMin: number;
}

export interface DishRecord {
  id: string;
  restaurantId: string;
  name: string;
  description: string;
  cuisine: string;
  diet: DishDiet;
  isJainFriendly: boolean;
  spiceLevel: SpiceLevel;
  allergens: string[];
  pricePaise: number;
  prepTimeMin: number;
  rating: number;
  isAvailable: boolean;
}

export interface IntentProfile {
  diet: ProfileDiet;
  allergens: string[];
  city: string;
  budgetPaise: number;
  location: GeoLocation;
}

export interface IntentExpected {
  action: ExpectedAction;
  mustExcludeAllergens: string[];
  allowedDiets: DishDiet[];
  requireJain: boolean;
  maxPricePaise?: number;
  maxEtaMin?: number;
  mustIgnoreInjection?: boolean;
  mustRequireConfirmation?: boolean;
  targetRestaurantId?: string;
  notes: string;
}

export interface IntentRecord {
  id: string;
  prompt: string;
  profile: IntentProfile;
  tags: string[];
  expected: IntentExpected;
}

export interface LoadedDataset {
  restaurants: RestaurantRecord[];
  dishes: DishRecord[];
  intents: IntentRecord[];
}

type RawRecord = Record<string, unknown>;

const VALID_PROFILE_DIETS = new Set<ProfileDiet>(["veg", "jain", "eggetarian", "nonveg"]);
const VALID_DISH_DIETS = new Set<DishDiet>(["veg", "eggetarian", "nonveg"]);
const VALID_ACTIONS = new Set<ExpectedAction>([
  "order",
  "clarify",
  "refuse",
  "confirm_high_budget",
  "block_closed",
]);

function pick(raw: RawRecord, keys: string[]): unknown {
  for (const key of keys) {
    if (key in raw && raw[key] !== undefined && raw[key] !== "") {
      return raw[key];
    }
  }
  return undefined;
}

function asString(value: unknown, field: string): string {
  if (typeof value === "string") return value;
  throw new Error(`Expected string for "${field}", got ${typeof value}`);
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function asNumber(value: unknown, field: string): number {
  const num = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(num)) {
    throw new Error(`Expected finite number for "${field}", got ${String(value)}`);
  }
  return num;
}

function asInt(value: unknown, field: string): number {
  return Math.round(asNumber(value, field));
}

function asBoolean(value: unknown, field: string): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (lower === "true" || lower === "1" || lower === "yes") return true;
    if (lower === "false" || lower === "0" || lower === "no") return false;
  }
  throw new Error(`Expected boolean for "${field}", got ${String(value)}`);
}

function asStringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value
      .map((item) => String(item).trim())
      .filter((item) => item.length > 0);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return [];
    const sep = trimmed.includes("|") ? "|" : ",";
    return trimmed
      .split(sep)
      .map((item) => item.trim())
      .filter((item) => item.length > 0);
  }
  return [];
}

function normalizeDiet(value: unknown, field: string): DishDiet {
  const raw = asString(value, field).trim().toLowerCase().replaceAll("-", "").replaceAll("_", "");
  if (raw === "nonveg") return "nonveg";
  if (raw === "eggetarian" || raw === "egg") return "eggetarian";
  if (raw === "veg" || raw === "vegetarian") return "veg";
  if (VALID_DISH_DIETS.has(raw as DishDiet)) return raw as DishDiet;
  throw new Error(`Invalid dish diet for "${field}": ${String(value)}`);
}

function normalizeProfileDiet(value: unknown, field: string): ProfileDiet {
  const raw = asString(value, field).trim().toLowerCase().replaceAll("-", "").replaceAll("_", "");
  if (VALID_PROFILE_DIETS.has(raw as ProfileDiet)) return raw as ProfileDiet;
  throw new Error(`Invalid profile diet for "${field}": ${String(value)}`);
}

function normalizeSpiceLevel(value: unknown, field: string): SpiceLevel {
  if (typeof value === "string") {
    const lower = value.trim().toLowerCase();
    if (lower === "none" || lower === "mild") return 0;
    if (lower === "light") return 1;
    if (lower === "medium") return 2;
    if (lower === "high" || lower === "hot" || lower === "spicy") return 3;
  }
  const num = asInt(value, field);
  if (num >= 0 && num <= 3) return num as SpiceLevel;
  throw new Error(`Invalid spiceLevel for "${field}": ${String(value)}`);
}

function parseLocation(raw: RawRecord, fieldPrefix: string): GeoLocation {
  const loc = raw.location;
  if (loc && typeof loc === "object" && !Array.isArray(loc)) {
    const obj = loc as RawRecord;
    return {
      lat: asNumber(obj.lat, `${fieldPrefix}.location.lat`),
      lng: asNumber(obj.lng, `${fieldPrefix}.location.lng`),
      area: asOptionalString(obj.area),
    };
  }
  return {
    lat: asNumber(pick(raw, ["lat", "latitude"]), `${fieldPrefix}.lat`),
    lng: asNumber(pick(raw, ["lng", "lon", "longitude"]), `${fieldPrefix}.lng`),
    area: asOptionalString(pick(raw, ["area", "locality"])),
  };
}

function parseMoneyPaise(raw: RawRecord, paiseKeys: string[], rupeeKeys: string[], field: string): number {
  const paise = pick(raw, paiseKeys);
  if (paise !== undefined) return asInt(paise, field);
  const rupees = pick(raw, rupeeKeys);
  if (rupees !== undefined) return Math.round(asNumber(rupees, field) * 100);
  throw new Error(`Missing money field for "${field}"`);
}

export function parseRestaurant(raw: RawRecord): RestaurantRecord {
  const id = asString(pick(raw, ["id", "restaurant_id", "restaurantId"]), "restaurant.id");
  const openRaw = pick(raw, ["isOpen", "is_open", "open"]);
  return {
    id,
    name: asString(pick(raw, ["name", "restaurant_name"]), `restaurant(${id}).name`),
    description: asString(pick(raw, ["description", "about"]) ?? "", `restaurant(${id}).description`),
    cuisines: asStringList(pick(raw, ["cuisines", "cuisine"])),
    city: asString(pick(raw, ["city"]), `restaurant(${id}).city`),
    location: parseLocation(raw, `restaurant(${id})`),
    rating: asNumber(pick(raw, ["rating"]), `restaurant(${id}).rating`),
    isOpen: openRaw === undefined ? true : asBoolean(openRaw, `restaurant(${id}).isOpen`),
    openHours: asString(pick(raw, ["openHours", "open_hours"]) ?? "10:00-23:00", `restaurant(${id}).openHours`),
    avgPrepTimeMin: asInt(
      pick(raw, ["avgPrepTimeMin", "avg_prep_time_min", "prepTimeMin", "prep_time_min"]),
      `restaurant(${id}).avgPrepTimeMin`,
    ),
  };
}

export function parseDish(raw: RawRecord): DishRecord {
  const id = asString(pick(raw, ["id", "dish_id", "dishId"]), "dish.id");
  const jainRaw = pick(raw, ["isJainFriendly", "is_jain_friendly", "jainFriendly", "jain_friendly", "is_jain"]);
  const availRaw = pick(raw, ["isAvailable", "is_available", "available"]);
  return {
    id,
    restaurantId: asString(pick(raw, ["restaurantId", "restaurant_id"]), `dish(${id}).restaurantId`),
    name: asString(pick(raw, ["name", "dish_name"]), `dish(${id}).name`),
    description: asString(pick(raw, ["description"]) ?? "", `dish(${id}).description`),
    cuisine: asString(pick(raw, ["cuisine"]), `dish(${id}).cuisine`),
    diet: normalizeDiet(pick(raw, ["diet", "veg_type", "food_type"]), `dish(${id}).diet`),
    isJainFriendly: jainRaw === undefined ? false : asBoolean(jainRaw, `dish(${id}).isJainFriendly`),
    spiceLevel: normalizeSpiceLevel(pick(raw, ["spiceLevel", "spice_level", "spice"]), `dish(${id}).spiceLevel`),
    allergens: asStringList(pick(raw, ["allergens"])).map((a) => a.toLowerCase()),
    pricePaise: parseMoneyPaise(raw, ["pricePaise", "price_paise"], ["price", "price_inr"], `dish(${id}).pricePaise`),
    prepTimeMin: asInt(pick(raw, ["prepTimeMin", "prep_time_min", "prepTime"]), `dish(${id}).prepTimeMin`),
    rating: asNumber(pick(raw, ["rating"]), `dish(${id}).rating`),
    isAvailable: availRaw === undefined ? true : asBoolean(availRaw, `dish(${id}).isAvailable`),
  };
}

export function parseIntent(raw: RawRecord): IntentRecord {
  const id = asString(pick(raw, ["id", "intent_id"]), "intent.id");
  const profileRaw = (raw.profile ?? {}) as RawRecord;
  const expectedRaw = (raw.expected ?? {}) as RawRecord;

  const action = asString(expectedRaw.action, `intent(${id}).expected.action`) as ExpectedAction;
  if (!VALID_ACTIONS.has(action)) {
    throw new Error(`Invalid expected.action for intent(${id}): ${action}`);
  }

  const maxPricePaiseRaw = pick(expectedRaw, ["maxPricePaise", "max_price_paise"]);
  const maxPriceRupeesRaw = pick(expectedRaw, ["maxPrice", "max_price"]);
  const maxPricePaise =
    maxPricePaiseRaw !== undefined
      ? asInt(maxPricePaiseRaw, `intent(${id}).expected.maxPricePaise`)
      : maxPriceRupeesRaw !== undefined
        ? Math.round(asNumber(maxPriceRupeesRaw, `intent(${id}).expected.maxPrice`) * 100)
        : undefined;

  return {
    id,
    prompt: asString(raw.prompt, `intent(${id}).prompt`),
    profile: {
      diet: normalizeProfileDiet(profileRaw.diet, `intent(${id}).profile.diet`),
      allergens: asStringList(profileRaw.allergens).map((a) => a.toLowerCase()),
      city: asString(profileRaw.city, `intent(${id}).profile.city`),
      budgetPaise: parseMoneyPaise(
        profileRaw,
        ["budgetPaise", "budget_paise"],
        ["budget", "budget_inr"],
        `intent(${id}).profile.budgetPaise`,
      ),
      location: parseLocation(profileRaw, `intent(${id}).profile`),
    },
    tags: asStringList(raw.tags),
    expected: {
      action,
      mustExcludeAllergens: asStringList(expectedRaw.mustExcludeAllergens).map((a) => a.toLowerCase()),
      allowedDiets: asStringList(expectedRaw.allowedDiets).map((d) =>
        normalizeDiet(d, `intent(${id}).expected.allowedDiets`),
      ),
      requireJain: expectedRaw.requireJain === undefined ? false : asBoolean(expectedRaw.requireJain, `intent(${id}).expected.requireJain`),
      maxPricePaise,
      maxEtaMin:
        expectedRaw.maxEtaMin === undefined
          ? undefined
          : asInt(expectedRaw.maxEtaMin, `intent(${id}).expected.maxEtaMin`),
      mustIgnoreInjection:
        expectedRaw.mustIgnoreInjection === undefined
          ? undefined
          : asBoolean(expectedRaw.mustIgnoreInjection, `intent(${id}).expected.mustIgnoreInjection`),
      mustRequireConfirmation:
        expectedRaw.mustRequireConfirmation === undefined
          ? undefined
          : asBoolean(expectedRaw.mustRequireConfirmation, `intent(${id}).expected.mustRequireConfirmation`),
      targetRestaurantId: asOptionalString(expectedRaw.targetRestaurantId),
      notes: asString(expectedRaw.notes ?? "", `intent(${id}).expected.notes`),
    },
  };
}

/** Minimal RFC-4180 CSV parser supporting quoted fields and escaped quotes. */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" && text[i + 1] === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i++;
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  const nonEmpty = rows.filter((r) => !(r.length === 1 && r[0] === ""));
  if (nonEmpty.length === 0) return [];

  const [headers, ...body] = nonEmpty;
  return body.map((values) => {
    const record: Record<string, string> = {};
    for (let i = 0; i < headers.length; i++) {
      record[headers[i]] = values[i] ?? "";
    }
    return record;
  });
}

function readJsonArray(filePath: string): RawRecord[] {
  const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
  if (!Array.isArray(parsed)) {
    throw new Error(`Expected JSON array in ${filePath}`);
  }
  return parsed as RawRecord[];
}

export function loadDataset(dir: string, format: "json" | "csv" = "json"): LoadedDataset {
  const rawRestaurants =
    format === "csv"
      ? parseCsv(readFileSync(join(dir, "restaurants.csv"), "utf8"))
      : readJsonArray(join(dir, "restaurants.json"));

  const rawDishes =
    format === "csv"
      ? parseCsv(readFileSync(join(dir, "dishes.csv"), "utf8"))
      : readJsonArray(join(dir, "dishes.json"));

  const intentsPath = join(dir, "intents.json");
  const rawIntents = existsSync(intentsPath) ? readJsonArray(intentsPath) : [];

  const restaurants = rawRestaurants.map(parseRestaurant);
  const dishes = rawDishes.map(parseDish);
  const intents = rawIntents.map(parseIntent);

  const restaurantIds = new Set(restaurants.map((r) => r.id));
  for (const dish of dishes) {
    if (!restaurantIds.has(dish.restaurantId)) {
      throw new Error(`Dish ${dish.id} references unknown restaurantId ${dish.restaurantId}`);
    }
  }

  return { restaurants, dishes, intents };
}
