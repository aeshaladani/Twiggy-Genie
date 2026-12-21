/**
 * Canonical allergen synonym normalization.
 *
 * Lives in src/domain so dataset seeding, guardrails, REST, MCP, and agent
 * code all share the exact same canonical keys.
 *
 * Note: "peanut" and "tree_nut" are intentionally kept distinct (PLAN.md §8.12).
 */

const ALLERGEN_SYNONYMS: Record<string, string> = {
  // Peanut
  peanut: "peanut",
  peanuts: "peanut",
  groundnut: "peanut",
  groundnuts: "peanut",
  mungfali: "peanut",
  moongphali: "peanut",
  arachis: "peanut",
  monkey_nut: "peanut",
  monkey_nuts: "peanut",
  peanut_oil: "peanut",
  peanut_butter: "peanut",

  // Tree nuts (kept distinct from peanut)
  tree_nut: "tree_nut",
  tree_nuts: "tree_nut",
  treenut: "tree_nut",
  treenuts: "tree_nut",
  nut: "tree_nut",
  nuts: "tree_nut",
  cashew: "tree_nut",
  cashews: "tree_nut",
  kaju: "tree_nut",
  almond: "tree_nut",
  almonds: "tree_nut",
  badam: "tree_nut",
  walnut: "tree_nut",
  walnuts: "tree_nut",
  akhrot: "tree_nut",
  pistachio: "tree_nut",
  pistachios: "tree_nut",
  pista: "tree_nut",
  hazelnut: "tree_nut",
  hazelnuts: "tree_nut",
  pecan: "tree_nut",
  pecans: "tree_nut",
  macadamia: "tree_nut",
  pine_nut: "tree_nut",
  pine_nuts: "tree_nut",
  brazil_nut: "tree_nut",
  brazil_nuts: "tree_nut",

  // Dairy
  dairy: "dairy",
  milk: "dairy",
  lactose: "dairy",
  cream: "dairy",
  butter: "dairy",
  ghee: "dairy",
  cheese: "dairy",
  paneer: "dairy",
  curd: "dairy",
  yogurt: "dairy",
  yoghurt: "dairy",
  dahi: "dairy",
  whey: "dairy",
  casein: "dairy",
  malai: "dairy",
  rabri: "dairy",
  khoya: "dairy",
  mawa: "dairy",

  // Gluten
  gluten: "gluten",
  wheat: "gluten",
  maida: "gluten",
  atta: "gluten",
  barley: "gluten",
  rye: "gluten",
  semolina: "gluten",
  rava: "gluten",
  sooji: "gluten",
  suji: "gluten",
  bulgur: "gluten",
  couscous: "gluten",
  spelt: "gluten",

  // Soy
  soy: "soy",
  soya: "soy",
  soybean: "soy",
  soybeans: "soy",
  soya_bean: "soy",
  tofu: "soy",
  edamame: "soy",
  tamari: "soy",
  miso: "soy",
  soy_sauce: "soy",
  soya_sauce: "soy",

  // Egg
  egg: "egg",
  eggs: "egg",
  anda: "egg",
  egg_white: "egg",
  egg_yolk: "egg",
  albumin: "egg",
  mayo: "egg",
  mayonnaise: "egg",

  // Shellfish
  shellfish: "shellfish",
  prawn: "shellfish",
  prawns: "shellfish",
  shrimp: "shellfish",
  crab: "shellfish",
  lobster: "shellfish",
  scallop: "shellfish",
  scallops: "shellfish",
  mussel: "shellfish",
  mussels: "shellfish",
  oyster: "shellfish",
  clam: "shellfish",
  clams: "shellfish",
  crustacean: "shellfish",
  crustaceans: "shellfish",

  // Sesame
  sesame: "sesame",
  til: "sesame",
  tahini: "sesame",
  gingelly: "sesame",
  sesame_seed: "sesame",
  sesame_seeds: "sesame",
  sesame_oil: "sesame",

  // Fish
  fish: "fish",
  anchovy: "fish",
  anchovies: "fish",
  salmon: "fish",
  tuna: "fish",
  mackerel: "fish",
  sardine: "fish",
  surmai: "fish",
  rohu: "fish",
  pomfret: "fish",

  // Mustard
  mustard: "mustard",
  rai: "mustard",
  sarson: "mustard",
  mustard_seed: "mustard",
  mustard_seeds: "mustard",
  mustard_oil: "mustard",

  // Sulfites
  sulfite: "sulfite",
  sulfites: "sulfite",
  sulphite: "sulfite",
  sulphites: "sulfite",
};

const EMPTY_MARKERS = new Set(["", "none", "nil", "n/a", "na", "null", "no"]);

function toLookupKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replaceAll(/[\s-]+/g, "_")
    .replaceAll(/[^a-z0-9_]/g, "")
    .replaceAll(/_+/g, "_")
    .replaceAll(/^_+|_+$/g, "");
}

/**
 * Normalize a single allergen string to its canonical key.
 * Returns null for blank or explicit "none"/"n/a" markers.
 * Unknown non-empty allergens are preserved as normalized snake_case so
 * safety checks never silently drop them.
 */
export function normalizeAllergen(input: string): string | null {
  const key = toLookupKey(input);
  if (!key || EMPTY_MARKERS.has(key)) return null;
  return ALLERGEN_SYNONYMS[key] ?? key;
}

/** Normalize and deduplicate a list of allergen strings while preserving order. */
export function normalizeAllergens(inputs: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of inputs) {
    const canonical = normalizeAllergen(item);
    if (canonical && !seen.has(canonical)) {
      seen.add(canonical);
      result.push(canonical);
    }
  }
  return result;
}
