/**
 * Invented recipes and deals for the Phase 5 T7 tests, shaped like the
 * `GET /api/recipe-deals` contract. No real store, product, price or id.
 */
import type { Recipe } from "@todo-app/shared";
import type { Deal, RecipeDealsResponse, RecipeOnSale } from "@todo-app/shared/recipe-deals";

export const T0 = "2026-12-01T15:00:00.000Z";

type Line = [name: string, quantity?: string];

export function recipe(id: string, name: string, lines: Line[], overrides: Partial<Recipe> = {}): Recipe {
  return {
    id,
    name,
    servings: 4,
    slot: "dinner",
    cuisine: null,
    cuisineSource: null,
    color: "#ffc23d",
    instructions: ["Cook it."],
    createdAt: T0,
    updatedAt: T0,
    ingredients: lines.map(([ingredientName, quantity = "1"], index) => ({
      id: `${id}-i${index}`,
      recipeId: id,
      name: ingredientName,
      quantity,
      storeQuantity: quantity,
      bulk: false,
    })),
    ...overrides,
  };
}

export function deal(fields: Partial<Deal> & Pick<Deal, "productId" | "description" | "promoPrice">): Deal {
  return {
    brand: null,
    size: null,
    soldBy: "UNIT",
    regularPrice: null,
    endsDay: "2026-12-08",
    tags: [],
    notes: [],
    usual: false,
    stockLevel: "HIGH",
    ...fields,
  };
}

/** A recipe's marks: the ingredients by index, each with its item. */
export function onSale(of: Recipe, picks: Array<[index: number, itemKey: string]>): RecipeOnSale {
  return {
    recipeId: of.id,
    updatedAt: of.updatedAt,
    onSale: picks.map(([index, itemKey]) => ({ ingredientId: of.ingredients[index].id, itemKey })),
    onSaleCount: new Set(picks.map(([, itemKey]) => itemKey)).size,
    mainCount: picks.length,
  };
}

export const CHICKEN = recipe("r1", "Sheet-pan chicken", [["Chicken thighs"], ["Onion"], ["Potatoes"]]);
export const SCRAMBLE = recipe("r2", "Breakfast scramble", [["Eggs"], ["Cheddar cheese"], ["Olive oil"]]);
export const TACOS = recipe("r3", "Beef tacos", [["Ground beef"], ["Tortillas"], ["Onion"]]);

export const THIGH_DEALS: Deal[] = [
  deal({
    productId: "p-thigh-1",
    brand: "Kroger",
    description: "Kroger® Boneless Skinless Chicken Thighs",
    size: "1.5 lb",
    promoPrice: 3.99,
    regularPrice: 4.29,
    notes: ["Your usual"],
    usual: true,
  }),
  deal({
    productId: "p-thigh-2",
    brand: "Meadowbrook",
    description: "Meadowbrook Bone-In Chicken Thighs",
    size: "1 lb",
    soldBy: "WEIGHT",
    promoPrice: 1.99,
    regularPrice: 2.49,
    endsDay: null,
    notes: ["Low stock"],
    stockLevel: "LOW",
  }),
];

export const ONION_DEALS: Deal[] = [
  deal({ productId: "p-onion", description: "Yellow Onions", size: "2 lb", promoPrice: 2.99, regularPrice: 3.79 }),
];

export const BEEF_DEALS: Deal[] = [
  deal({
    productId: "p-beef",
    brand: "Kroger",
    description: "Kroger® 80% Lean Ground Beef",
    promoPrice: 4.49,
    regularPrice: 5.49,
  }),
];

export function response(overrides: Partial<RecipeDealsResponse> = {}): RecipeDealsResponse {
  return {
    store: { name: "Example Market Exampleton" },
    checkedAt: "2026-12-04T15:42:00.000Z",
    partial: false,
    termsChecked: 6,
    termsSkipped: 0,
    showSavings: true,
    ideas: [],
    recipes: [
      onSale(CHICKEN, [
        [0, "chicken thighs"],
        [1, "onion"],
      ]),
      onSale(TACOS, [
        [0, "ground beef"],
        [2, "onion"],
      ]),
    ],
    deals: { "chicken thighs": THIGH_DEALS, onion: ONION_DEALS, "ground beef": BEEF_DEALS },
    ...overrides,
  };
}
