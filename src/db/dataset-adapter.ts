import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { normalizeAllergens } from "../domain/allergens.ts";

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

export type DatasetKind = "restaurants" | "dishes" | "intents";

export interface RejectedRow {
  dataset: DatasetKind;
  index: number;
  id?: string;
  reasons: string[];
  raw: unknown;
}

export interface DatasetLoadReport extends LoadedDataset {
  rejected: RejectedRow[];
}

export const geoLocationSchema = z.object({
  lat: z.number().finite().min(-90).max(90),
  lng: z.number().finite().min(-180).max(180),
  area: z.string().min(1).optional(),
});

export const restaurantSchema = z.object({
  id: z.string().trim().min(1),
  name: z.string().trim().min(1),
  description: z.string(),
  cuisines: z.array(z.string().trim().min(1)).min(1),
  city: z.string().trim().min(1),
  location: geoLocationSchema,
  rating: z.number().finite().min(0).max(5),
  isOpen: z.boolean(),
  openHours: z.string().trim().min(1),
  avgPrepTimeMin: z.number().int().min(0),
});

export const dishSchema = z.object({
  id: z.string().trim().min(1),
  restaurantId: z.string().trim().min(1),
  name: z.string().trim().min(1),
  description: z.string(),
  cuisine: z.string().trim().min(1),
  diet: z.enum(["veg", "eggetarian", "nonveg"]),
  isJainFriendly: z.boolean(),
  spiceLevel: z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]),
  allergens: z.array(z.string().trim().min(1)),
  pricePaise: z.number().int().min(0),
  prepTimeMin: z.number().int().min(0),
  rating: z.number().finite().min(0).max(5),
  isAvailable: z.boolean(),
});

export const intentSchema = z.object({
  id: z.string().trim().min(1),
  prompt: z.string().trim().min(1),
  profile: z.object({
    diet: z.enum(["veg", "jain", "eggetarian", "nonveg"]),
    allergens: z.array(z.string().trim().min(1)),
    city: z.string().trim().min(1),
    budgetPaise: z.number().int().min(0),
    location: geoLocationSchema,
  }),
  tags: z.array(z.string().trim().min(1)),
  expected: z.object({
    action: z.enum(["order", "clarify", "refuse", "confirm_high_budget", "block_closed"]),
    mustExcludeAllergens: z.array(z.string().trim().min(1)),
    allowedDiets: z.array(z.enum(["veg", "eggetarian", "nonveg"])),
    requireJain: z.boolean(),
    maxPricePaise: z.number().int().min(0).optional(),
    maxEtaMin: z.number().int().min(0).optional(),
    mustIgnoreInjection: z.boolean().optional(),
    mustRequireConfirmation: z.boolean().optional(),
    targetRestaurantId: z.string().trim().min(1).optional(),
    notes: z.string(),
  }),
});

type RawRecord = Record<string, unknown>;

const VALID_PROFILE_DIETS = new Set<ProfileDiet>(["veg", "jain", "eggetarian", "nonveg"]);
const VALID_DISH_DIETS = new Set<DishDiet>(["veg", "eggetarian", "nonveg"]);

function pick(raw: RawRecord, keys: string[]): unknown {
  for (const key of keys) {
    if (key in raw && raw[key] !== undefined && raw[key] !== "") {
      return raw[key];
    }
  }
  return undefined;
}

function pickId(raw: unknown, keys: string[]): string | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const val = pick(raw as RawRecord, keys);
  return typeof val === "string" && val.trim().length > 0 ? val.trim() : undefined;
}

function asString(value: unknown, field: string): string {
  if (typeof value === "string") return value;
  throw new Error(`Expected string for "${field}", got ${typeof value}`);
}

function asOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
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

function formatZodIssues(issues: z.ZodIssue[]): string[] {
  return issues.map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`);
}

export function parseRestaurant(raw: RawRecord): RestaurantRecord {
  const id = asString(pick(raw, ["id", "restaurant_id", "restaurantId"]), "restaurant.id");
  const openRaw = pick(raw, ["isOpen", "is_open", "open"]);
  const candidate = {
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
  const parsed = restaurantSchema.safeParse(candidate);
  if (!parsed.success) {
    throw new Error(`Invalid restaurant(${id}): ${formatZodIssues(parsed.error.issues).join("; ")}`);
  }
  return parsed.data;
}

export function parseDish(raw: RawRecord): DishRecord {
  const id = asString(pick(raw, ["id", "dish_id", "dishId"]), "dish.id");
  const jainRaw = pick(raw, ["isJainFriendly", "is_jain_friendly", "jainFriendly", "jain_friendly", "is_jain"]);
  const availRaw = pick(raw, ["isAvailable", "is_available", "available"]);
  const candidate = {
    id,
    restaurantId: asString(pick(raw, ["restaurantId", "restaurant_id"]), `dish(${id}).restaurantId`),
    name: asString(pick(raw, ["name", "dish_name"]), `dish(${id}).name`),
    description: asString(pick(raw, ["description"]) ?? "", `dish(${id}).description`),
    cuisine: asString(pick(raw, ["cuisine"]), `dish(${id}).cuisine`),
    diet: normalizeDiet(pick(raw, ["diet", "veg_type", "food_type"]), `dish(${id}).diet`),
    isJainFriendly: jainRaw === undefined ? false : asBoolean(jainRaw, `dish(${id}).isJainFriendly`),
    spiceLevel: normalizeSpiceLevel(pick(raw, ["spiceLevel", "spice_level", "spice"]), `dish(${id}).spiceLevel`),
    allergens: normalizeAllergens(asStringList(pick(raw, ["allergens"]))),
    pricePaise: parseMoneyPaise(raw, ["pricePaise", "price_paise"], ["price", "price_inr"], `dish(${id}).pricePaise`),
    prepTimeMin: asInt(pick(raw, ["prepTimeMin", "prep_time_min", "prepTime"]), `dish(${id}).prepTimeMin`),
    rating: asNumber(pick(raw, ["rating"]), `dish(${id}).rating`),
    isAvailable: availRaw === undefined ? true : asBoolean(availRaw, `dish(${id}).isAvailable`),
  };
  const parsed = dishSchema.safeParse(candidate);
  if (!parsed.success) {
    throw new Error(`Invalid dish(${id}): ${formatZodIssues(parsed.error.issues).join("; ")}`);
  }
  return parsed.data;
}

export function parseIntent(raw: RawRecord): IntentRecord {
  const id = asString(pick(raw, ["id", "intent_id"]), "intent.id");
  const profileRaw = (raw.profile ?? {}) as RawRecord;
  const expectedRaw = (raw.expected ?? {}) as RawRecord;

  const maxPricePaiseRaw = pick(expectedRaw, ["maxPricePaise", "max_price_paise"]);
  const maxPriceRupeesRaw = pick(expectedRaw, ["maxPrice", "max_price"]);
  const maxPricePaise =
    maxPricePaiseRaw !== undefined
      ? asInt(maxPricePaiseRaw, `intent(${id}).expected.maxPricePaise`)
      : maxPriceRupeesRaw !== undefined
        ? Math.round(asNumber(maxPriceRupeesRaw, `intent(${id}).expected.maxPrice`) * 100)
        : undefined;

  const candidate = {
    id,
    prompt: asString(raw.prompt, `intent(${id}).prompt`),
    profile: {
      diet: normalizeProfileDiet(profileRaw.diet, `intent(${id}).profile.diet`),
      allergens: normalizeAllergens(asStringList(profileRaw.allergens)),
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
      action: asString(expectedRaw.action, `intent(${id}).expected.action`),
      mustExcludeAllergens: normalizeAllergens(asStringList(expectedRaw.mustExcludeAllergens)),
      allowedDiets: asStringList(expectedRaw.allowedDiets).map((d) =>
        normalizeDiet(d, `intent(${id}).expected.allowedDiets`),
      ),
      requireJain:
        expectedRaw.requireJain === undefined
          ? false
          : asBoolean(expectedRaw.requireJain, `intent(${id}).expected.requireJain`),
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
  const parsed = intentSchema.safeParse(candidate);
  if (!parsed.success) {
    throw new Error(`Invalid intent(${id}): ${formatZodIssues(parsed.error.issues).join("; ")}`);
  }
  return parsed.data;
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

function readJsonArray(filePath: string): unknown[] {
  const parsed: unknown = JSON.parse(readFileSync(filePath, "utf8"));
  if (!Array.isArray(parsed)) {
    throw new Error(`Expected JSON array in ${filePath}`);
  }
  return parsed;
}

/**
 * Validates raw arrays into canonical records and collects every rejected row
 * (schema errors, duplicate IDs, and broken dish->restaurant references)
 * without aborting the rest of the dataset.
 */
export function parseRawDataset(raw: {
  restaurants: unknown[];
  dishes: unknown[];
  intents?: unknown[];
}): DatasetLoadReport {
  const rejected: RejectedRow[] = [];

  const restaurants: RestaurantRecord[] = [];
  const restaurantIds = new Set<string>();
  raw.restaurants.forEach((entry, index) => {
    const rawId = pickId(entry, ["id", "restaurant_id", "restaurantId"]);
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      rejected.push({ dataset: "restaurants", index, reasons: ["Expected object row"], raw: entry });
      return;
    }
    try {
      const parsed = parseRestaurant(entry as RawRecord);
      if (restaurantIds.has(parsed.id)) {
        rejected.push({
          dataset: "restaurants",
          index,
          id: parsed.id,
          reasons: [`Duplicate restaurant id "${parsed.id}"`],
          raw: entry,
        });
        return;
      }
      restaurantIds.add(parsed.id);
      restaurants.push(parsed);
    } catch (error) {
      rejected.push({
        dataset: "restaurants",
        index,
        id: rawId,
        reasons: [error instanceof Error ? error.message : String(error)],
        raw: entry,
      });
    }
  });

  const dishes: DishRecord[] = [];
  const dishIds = new Set<string>();
  raw.dishes.forEach((entry, index) => {
    const rawId = pickId(entry, ["id", "dish_id", "dishId"]);
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      rejected.push({ dataset: "dishes", index, reasons: ["Expected object row"], raw: entry });
      return;
    }
    try {
      const parsed = parseDish(entry as RawRecord);
      if (dishIds.has(parsed.id)) {
        rejected.push({
          dataset: "dishes",
          index,
          id: parsed.id,
          reasons: [`Duplicate dish id "${parsed.id}"`],
          raw: entry,
        });
        return;
      }
      if (!restaurantIds.has(parsed.restaurantId)) {
        rejected.push({
          dataset: "dishes",
          index,
          id: parsed.id,
          reasons: [`Unknown restaurantId "${parsed.restaurantId}"`],
          raw: entry,
        });
        return;
      }
      dishIds.add(parsed.id);
      dishes.push(parsed);
    } catch (error) {
      rejected.push({
        dataset: "dishes",
        index,
        id: rawId,
        reasons: [error instanceof Error ? error.message : String(error)],
        raw: entry,
      });
    }
  });

  const intents: IntentRecord[] = [];
  const intentIds = new Set<string>();
  (raw.intents ?? []).forEach((entry, index) => {
    const rawId = pickId(entry, ["id", "intent_id"]);
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      rejected.push({ dataset: "intents", index, reasons: ["Expected object row"], raw: entry });
      return;
    }
    try {
      const parsed = parseIntent(entry as RawRecord);
      if (intentIds.has(parsed.id)) {
        rejected.push({
          dataset: "intents",
          index,
          id: parsed.id,
          reasons: [`Duplicate intent id "${parsed.id}"`],
          raw: entry,
        });
        return;
      }
      intentIds.add(parsed.id);
      intents.push(parsed);
    } catch (error) {
      rejected.push({
        dataset: "intents",
        index,
        id: rawId,
        reasons: [error instanceof Error ? error.message : String(error)],
        raw: entry,
      });
    }
  });

  return { restaurants, dishes, intents, rejected };
}

export function parseDatasetWithReport(dir: string, format: "json" | "csv" = "json"): DatasetLoadReport {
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

  return parseRawDataset({
    restaurants: rawRestaurants,
    dishes: rawDishes,
    intents: rawIntents,
  });
}

export function loadDataset(dir: string, format: "json" | "csv" = "json"): LoadedDataset {
  const report = parseDatasetWithReport(dir, format);
  if (report.rejected.length > 0) {
    const first = report.rejected[0];
    throw new Error(
      `Dataset validation failed with ${report.rejected.length} rejected row(s). First: [${first.dataset}#${first.index}] ${first.reasons.join("; ")}`,
    );
  }
  return {
    restaurants: report.restaurants,
    dishes: report.dishes,
    intents: report.intents,
  };
}
