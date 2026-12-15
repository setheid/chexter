/**
 * Invented meal ideas for the Phase 6 T8 tests, shaped like the
 * `GET /api/meal-ideas` contract and recipe-deals' `ideas`. No real store,
 * product, price or id.
 */
import type { MealIdea, MealIdeaBatch, MealIdeasResponse } from "@todo-app/shared/meal-ideas";
import type { RecipeOnSale } from "@todo-app/shared/recipe-deals";

export const CREATED_AT = "2026-12-15T01:12:00.000Z";
/** Monday 00:00 UTC. */
export const NEXT_WEEK = "2026-12-21T00:00:00.000Z";

export function idea(id: string, title: string, overrides: Partial<MealIdea> = {}): MealIdea {
  return {
    id,
    title,
    description: `${title}, cooked simply.`,
    cuisine: "mexican",
    kind: "close",
    totalMinutes: 35,
    servings: 4,
    ingredients: [
      { name: "Chicken thighs", quantity: "1.5 lbs", storeQuantity: "1.5 lbs", bulk: false },
      { name: "Onion", quantity: "1", storeQuantity: "1 onion", bulk: false },
      { name: "Olive oil", quantity: "1 tbsp", storeQuantity: "1 bottle", bulk: true },
    ],
    steps: ["Sear.", "Serve."],
    anchors: ["chicken thighs"],
    why: "Built on chicken thighs, which you buy",
    familiarity: { bought: 2, of: 2 },
    mainIngredients: [
      { itemKey: "chicken thigh", name: "Chicken thighs" },
      { itemKey: "onion", name: "Onion" },
    ],
    feedback: null,
    savedRecipeId: null,
    ...overrides,
  };
}

export const TACOS_IDEA = idea("i1", "Smoky Chicken Thigh Tacos");
export const ZITI_IDEA = idea("i2", "Baked Ziti with Sausage", {
  cuisine: "italian",
  familiarity: { bought: 0, of: 3 },
});
export const COD_IDEA = idea("i3", "Miso-Glazed Cod", { cuisine: "japanese", kind: "new", totalMinutes: 25 });

export function batch(overrides: Partial<MealIdeaBatch> = {}): MealIdeaBatch {
  return {
    id: "b1",
    status: "ready",
    createdAt: CREATED_AT,
    expiresAt: "2026-12-22T01:12:00.000Z",
    refreshesLeft: 2,
    nextAllowedAt: null,
    saleContext: "sales",
    ideas: [TACOS_IDEA, ZITI_IDEA, COD_IDEA],
    failure: null,
    ...overrides,
  };
}

export function writing(overrides: Partial<MealIdeaBatch> = {}): MealIdeaBatch {
  return batch({ id: "b2", status: "writing", ideas: [], ...overrides });
}

export function ideasResponse(overrides: Partial<MealIdeasResponse> = {}): MealIdeasResponse {
  return { batch: batch(), lastFailure: null, budget: { exhausted: false, resetsOn: null }, ...overrides };
}

/** An idea's marks in recipe-deals' `ideas`: lines by place, each with its item. */
export function ideaOnSale(of: MealIdea, picks: Array<[place: number, itemKey: string]>, createdAt = CREATED_AT) {
  return {
    recipeId: of.id,
    updatedAt: createdAt,
    onSale: picks.map(([place, itemKey]) => ({ ingredientId: String(place), itemKey })),
    onSaleCount: new Set(picks.map(([, itemKey]) => itemKey)).size,
    mainCount: picks.length,
  } satisfies RecipeOnSale;
}
