/**
 * The relevance table for `matchProductToItem` (Phase 5 T4): invented product
 * titles in Kroger's style, each against one or more item keys, with the
 * result expected. This is the review surface for matching, as
 * `item-lines.ts` is for `normalizeItem`: a change that moves a row is a
 * change to which sales mark which recipes.
 *
 * Its `ambiguous` rows are also the product check's eval set (Phase 6 T10,
 * `pnpm llm:eval -- --kind productCheck`), which is why it lives in `src`, as
 * its own subpath (`@todo-app/shared/product-matches`): the backend's eval
 * script reads it. No screen imports it.
 *
 * Every title and brand here is invented. `produce: true` gives the product
 * the category that `KROGER_CATEGORY_TYPES` maps to produce, read from the
 * table so no Kroger string is written here (`productMatchCategories`).
 *
 * - `exact`: the product is the item.
 * - `close`: the product is a kind of the item ("red onion" for `onion`).
 * - `{ ambiguous: true }`: code can't tell, since a type is missing, and the
 *   model should say the product is the item ("pork shoulder roast" for
 *   `pork shoulder`).
 * - `{ ambiguous: false }`: code can't tell, and the model should say it
 *   isn't: a near miss ("chicken noodle soup" for `chicken`).
 * - `null`: not the item, however alike the words ("tomato sauce" for `tomato`).
 */
import { KROGER_CATEGORY_TYPES } from "./kroger-vocabulary";

export type ProductMatchExpectation = "exact" | "close" | null | { ambiguous: boolean };

export type ProductMatchCase = {
  description: string;
  brand: string | null;
  produce?: boolean;
  expect: Record<string, ProductMatchExpectation>;
};

/** A category that types no product, for the rows that aren't produce. */
const OTHER_AISLE = "Example Aisle";

/** A case's product categories: the one `KROGER_CATEGORY_TYPES` maps to produce, or one that types nothing. */
export function productMatchCategories(testCase: Pick<ProductMatchCase, "produce">): string[] {
  if (!testCase.produce) return [OTHER_AISLE];
  return [Object.entries(KROGER_CATEGORY_TYPES).find(([, type]) => type === "produce")![0]];
}

/** What the matcher should answer for an expectation: an `ambiguous` row's verdict is the model's, not the matcher's. */
export function expectedMatch(expectation: ProductMatchExpectation): "exact" | "close" | "ambiguous" | null {
  return expectation !== null && typeof expectation === "object" ? "ambiguous" : expectation;
}

export const PRODUCT_MATCH_CASES: ProductMatchCase[] = [
  // Chicken
  {
    description: "Testwood® Boneless Skinless Chicken Thighs",
    brand: "Testwood",
    expect: { "chicken thigh": "exact", chicken: "close", "chicken breast": null },
  },
  {
    description: "Example Farms Chicken Thigh Seasoning 2.5 oz",
    brand: "Example Farms",
    expect: { "chicken thigh": null, chicken: null, seasoning: "close" },
  },
  {
    description: "Sample Valley Boneless Skinless Chicken Breasts Family Pack",
    brand: "Sample Valley",
    expect: { "chicken breast": "exact", chicken: "close", "chicken thigh": null },
  },
  {
    description: "Example Farms® Organic Chicken Breast Tenderloins",
    brand: "Example Farms",
    // "Chicken breast tenderloin" has no type, so code can't tell; the tenderloins are cut from the breast.
    expect: { "chicken breast": { ambiguous: true }, "chicken tenderloin": null, chicken: { ambiguous: true } },
  },
  {
    description: "Testwood Bone-In Chicken Drumsticks Value Pack",
    brand: "Testwood",
    expect: { "chicken drumstick": "close", chicken: "close", drumstick: "close" },
  },
  {
    description: "Example Farms Whole Chicken",
    brand: "Example Farms",
    expect: { "whole chicken": "exact", chicken: "close" },
  },
  {
    description: "Placeholder Mills Chicken Noodle Soup 10.75 oz",
    brand: "Placeholder Mills",
    expect: { chicken: { ambiguous: false }, noodle: { ambiguous: false }, "egg noodle": null },
  },
  {
    description: "Example Farms Chicken Pot Pie 10 oz",
    brand: "Example Farms",
    expect: { chicken: { ambiguous: false }, "chicken pot pie": "exact" },
  },
  {
    description: "Sample Valley Chicken Nuggets Frozen",
    brand: "Sample Valley",
    expect: { chicken: { ambiguous: false }, "chicken nugget": { ambiguous: true } },
  },
  {
    description: "Example Farms Chicken Breasts with Example Rub® Seasoning",
    brand: "Example Farms",
    expect: { "chicken breast": "exact", chicken: "close", seasoning: null },
  },
  {
    description: "Sample Valley Chicken Broth 32 oz",
    brand: "Sample Valley",
    expect: { chicken: null, "chicken broth": "exact" },
  },
  {
    description: "Testwood Chicken Apple Sausage 12 oz",
    brand: "Testwood",
    expect: { chicken: null, apple: null, sausage: "close" },
  },

  // Beef, pork, turkey
  {
    description: "Sample Valley® 80% Lean 20% Fat Ground Beef 1 lb",
    brand: "Sample Valley",
    expect: { "ground beef": "close", beef: "close", "ground turkey": null },
  },
  {
    description: "Example Farms Ground Beef 80/20",
    brand: "Example Farms",
    expect: { "ground beef": "exact", beef: "close" },
  },
  {
    description: "Testwood Reserve™ Angus Beef Chuck Roast",
    brand: "Testwood Reserve",
    expect: { "chuck roast": "close", "beef chuck roast": "close", beef: "close", pork: null },
  },
  {
    description: "Sample Valley Beef Flank Steak",
    brand: "Sample Valley",
    expect: { "flank steak": "close", steak: "close", beef: "close" },
  },
  {
    description: "Testwood Beef Jerky Original 3.25 oz",
    brand: "Testwood",
    expect: { beef: { ambiguous: false }, "beef jerky": "exact" },
  },
  {
    description: "Example Farms Bone-In Pork Chops",
    brand: "Example Farms",
    expect: { "pork chop": "close", pork: "close", "bone-in pork chop": "exact" },
  },
  {
    description: "Testwood Pork Chops Bone-In Value Pack",
    brand: "Testwood",
    expect: { "pork chop": "exact", pork: "close", "bone-in pork chop": null },
  },
  {
    description: "Sample Valley Pork Shoulder Roast",
    brand: "Sample Valley",
    // "Pork shoulder roast" has no type (Phase 6 T2's note), so code can't tell.
    expect: { "pork shoulder": { ambiguous: true }, pork: { ambiguous: true } },
  },
  {
    description: "Sample Valley Beef Stew Meat",
    brand: "Sample Valley",
    expect: { beef: { ambiguous: true }, "stew meat": "close" },
  },
  {
    description: "Testwood Beef Bouillon Cubes",
    brand: "Testwood",
    expect: { beef: { ambiguous: false }, "beef bouillon": { ambiguous: true } },
  },
  {
    description: "Sample Valley Beef Ravioli 15 oz Can",
    brand: "Sample Valley",
    expect: { beef: { ambiguous: false }, ravioli: "close" },
  },
  {
    description: "Testwood Pork Rinds Original",
    brand: "Testwood",
    expect: { pork: { ambiguous: false } },
  },
  {
    description: "Sample Valley Turkey Breast Roast",
    brand: "Sample Valley",
    expect: { "turkey breast": { ambiguous: true }, turkey: { ambiguous: true } },
  },
  {
    description: "Testwood Lean Ground Turkey 93/7",
    brand: "Testwood",
    expect: { "ground turkey": "close", turkey: "close", "ground beef": null },
  },
  {
    description: "Example Farms Turkey Bacon 12 oz",
    brand: "Example Farms",
    expect: { turkey: null, bacon: null },
  },

  // Seafood and tofu
  {
    description: "Sample Valley Fresh Atlantic Salmon Fillets",
    brand: "Sample Valley",
    expect: { salmon: "close", "salmon fillet": "close", "atlantic salmon fillet": "exact", tilapia: null },
  },
  {
    description: "Example Farms® Raw Large Shrimp 31-40 ct",
    brand: "Example Farms",
    expect: { shrimp: "close", "raw shrimp": "exact", "shrimp cocktail": null },
  },
  {
    description: "Testwood Atlantic Salmon Portions Skin-On",
    brand: "Testwood",
    expect: { salmon: { ambiguous: true }, "atlantic salmon": { ambiguous: true }, "salmon fillet": null },
  },
  {
    description: "Example Farms Tilapia Loins",
    brand: "Example Farms",
    expect: { tilapia: { ambiguous: true } },
  },
  {
    description: "Testwood Chunk Light Tuna in Water 5 oz Can",
    brand: "Testwood",
    expect: { tuna: null },
  },
  {
    description: "Sample Valley Organic® Firm Tofu 14 oz",
    brand: "Sample Valley Organic",
    expect: { tofu: "close", "firm tofu": "exact", "silken tofu": null },
  },

  // Onions and alliums
  {
    description: "Testwood Organic® Yellow Onions 3 lb Bag",
    brand: "Testwood Organic",
    expect: { "yellow onion": "exact", onion: "close", "red onion": null },
  },
  {
    description: "Red Onion",
    brand: null,
    produce: true,
    expect: { "red onion": "exact", onion: "close", "yellow onion": null },
  },
  {
    description: "Organic Red Onion",
    brand: null,
    produce: true,
    expect: { "red onion": "exact", onion: "close" },
  },
  {
    description: "Green Onions Bunch",
    brand: null,
    produce: true,
    expect: { "green onion": "exact", onion: null, scallion: null },
  },
  {
    description: "Scallions Bunch",
    brand: null,
    produce: true,
    expect: { "green onion": "exact", onion: null, scallion: null },
  },
  {
    description: "Chicken Thighs with Example Glaze™ Red Onions",
    brand: null,
    expect: { "chicken thigh": "exact", chicken: "close", "red onion": null, onion: null },
  },
  {
    description: "Example Farms Onion Powder 2.6 oz",
    brand: "Example Farms",
    expect: { onion: null, "onion powder": "exact" },
  },
  {
    description: "Sample Valley Frozen Onion Rings 20 oz",
    brand: "Sample Valley",
    expect: { onion: null },
  },
  {
    description: "Garlic",
    brand: null,
    produce: true,
    expect: { garlic: "exact", "garlic powder": null },
  },
  {
    description: "Testwood Minced Garlic in Water 8 oz Jar",
    brand: "Testwood",
    expect: { garlic: null },
  },

  // Tomatoes and peppers
  {
    description: "Roma Tomatoes",
    brand: null,
    produce: true,
    expect: { "roma tomato": "exact", tomato: "close", "tomato sauce": null },
  },
  {
    description: "Grape Tomatoes 1 pt",
    brand: null,
    produce: true,
    expect: { "grape tomato": "exact", tomato: "close", grape: null },
  },
  {
    description: "Placeholder Mills® Tomato Sauce 15 oz Can",
    brand: "Placeholder Mills",
    expect: { tomato: null, "tomato sauce": "exact" },
  },
  {
    description: "Example Farms Diced Tomatoes 14.5 oz",
    brand: "Example Farms",
    expect: { tomato: null, "diced tomato": "exact" },
  },
  {
    description: "Green Bell Pepper",
    brand: null,
    produce: true,
    expect: { "bell pepper": "close", "green bell pepper": "exact", pepper: null },
  },
  {
    description: "Sample Valley Lemon Pepper Seasoning",
    brand: "Sample Valley",
    expect: { lemon: null, "lemon pepper": "close", pepper: "close" },
  },

  // Other produce
  {
    description: "Russet Potatoes 5 lb Bag",
    brand: null,
    produce: true,
    expect: { "russet potato": "exact", potato: "close", "sweet potato": null },
  },
  {
    description: "Sweet Potatoes",
    brand: null,
    produce: true,
    expect: { "sweet potato": "exact", potato: null },
  },
  {
    description: "Testwood Baby Spinach 5 oz Clamshell",
    brand: "Testwood",
    expect: { "baby spinach": "exact", spinach: "close" },
  },
  {
    description: "Broccoli Crowns",
    brand: null,
    produce: true,
    expect: { broccoli: "exact", "broccoli slaw": null },
  },
  {
    description: "Cilantro Bunch",
    brand: null,
    produce: true,
    expect: { cilantro: "exact" },
  },
  {
    description: "Limes",
    brand: null,
    produce: true,
    expect: { lime: "exact", "key lime": null },
  },
  {
    description: "Example Farms 100% Lemon Juice 15 oz",
    brand: "Example Farms",
    expect: { lemon: null, "lemon juice": "close" },
  },
  {
    description: "Sliced White Mushrooms 8 oz",
    brand: null,
    produce: true,
    expect: { mushroom: "close", "white mushroom": "close" },
  },
  {
    description: "Sample Valley Cream of Mushroom Soup",
    brand: "Sample Valley",
    expect: { mushroom: null },
  },
  {
    description: "Carrots 2 lb Bag",
    brand: null,
    produce: true,
    expect: { carrot: "exact", "baby carrot": null },
  },
  {
    description: "Hass Avocados",
    brand: null,
    produce: true,
    expect: { avocado: "close", "hass avocado": "exact", "avocado oil": null },
  },
  {
    description: "Honeycrisp Apples",
    brand: null,
    produce: true,
    expect: { apple: "close", "honeycrisp apple": "exact", pineapple: null },
  },
  {
    description: "Testwood Apple Pie 24 oz",
    brand: "Testwood",
    expect: { apple: null },
  },
  {
    description: "Zucchini Squash",
    brand: null,
    produce: true,
    expect: { zucchini: null, squash: "close", "zucchini squash": "exact" },
  },
  {
    description: "Butternut Squash",
    brand: null,
    produce: true,
    expect: { "butternut squash": "exact", squash: "close" },
  },
  {
    description: "Strawberries 1 lb",
    brand: null,
    produce: true,
    expect: { strawberry: "exact", "strawberry yogurt": null },
  },
  {
    description: "Example Farms Strawberry Greek Yogurt",
    brand: "Example Farms",
    expect: { strawberry: null },
  },
  {
    description: "Tomatoes on the Vine",
    brand: null,
    produce: true,
    expect: { tomato: "exact", vine: null },
  },
  {
    description: "Wild Ramps",
    brand: null,
    produce: true,
    expect: { ramp: "close", "wild ramp": "exact" },
  },
  {
    description: "Sample Valley Ramp Pesto 6 oz",
    brand: "Sample Valley",
    expect: { ramp: { ambiguous: false } },
  },

  // Pasta and its near misses
  {
    description: "Example Mills® Penne Rigate Pasta 16 oz",
    brand: "Example Mills",
    expect: { "penne rigate pasta": "exact", pasta: "close", penne: "close" },
  },
  {
    description: "Sample Valley® Gluten Free Penne Pasta 12 oz",
    brand: "Sample Valley",
    // "Gluten free" is a tag a rule requires, not part of the item (2026-12-14), as "organic" is.
    expect: { pasta: "close", penne: "close", "penne pasta": "exact" },
  },
  {
    description: "Example Mills Spaghetti 16 oz",
    brand: "Example Mills",
    expect: { spaghetti: "exact", "spaghetti squash": null, "spaghetti sauce": null },
  },
  {
    description: "Spaghetti Squash",
    brand: null,
    produce: true,
    expect: { spaghetti: null, squash: "close", "spaghetti squash": "exact" },
  },
  {
    description: "Placeholder Mills Marinara Spaghetti Sauce 24 oz Jar",
    brand: "Placeholder Mills",
    expect: { spaghetti: null },
  },
  {
    description: "Sample Valley Penne Pasta Salad",
    brand: "Sample Valley",
    expect: { penne: { ambiguous: false }, pasta: { ambiguous: false } },
  },
  {
    description: "Testwood® Wide Egg Noodles 12 oz",
    brand: "Testwood",
    expect: { egg: null, "egg noodle": "close", noodle: "close" },
  },
  {
    description: "Testwood Elbow Macaroni",
    brand: "Testwood",
    expect: { "elbow macaroni": "exact", macaroni: "close", "macaroni and cheese": null },
  },

  // Dairy, eggs and pantry: matched, but not main ingredients (the type decides that later)
  {
    description: "Example Farms® Large Grade A Eggs 12 ct",
    brand: "Example Farms",
    expect: { egg: "close", "egg noodle": null },
  },
  {
    description: "Sample Valley Shredded Mozzarella Cheese 8 oz",
    brand: "Sample Valley",
    expect: { "mozzarella cheese": "close", cheese: "close", mozzarella: "close" },
  },
  {
    description: "Testwood Extra Virgin Olive Oil 16.9 fl oz",
    brand: "Testwood",
    expect: { "olive oil": "close", "extra virgin olive oil": "exact", olive: null },
  },
];
