import { describe, expect, it } from "vitest";
import {
  createBucketRequestSchema,
  createMealPlanEntryRequestSchema,
  createRecipeRequestSchema,
  generateShoppingListRequestSchema,
  groceryItemKey,
  INGREDIENT_NAME_MAX_LENGTH,
  ingredientInputSchema,
  RECIPE_SERVINGS_MAX,
  REORDER_MAX_IDS,
  reorderTodosRequestSchema,
  servingsCeiling,
  SHOPPING_LIST_MAX_LINES,
  STORE_QUANTITY_MAX_LENGTH,
  updateMealPlanEntryRequestSchema,
  updateRecipeRequestSchema,
} from "../src";

const weekOf = "2026-06-29T00:00:00.000Z";
const id = "507f1f77bcf86cd799439011";

describe("reorder request", () => {
  it(`accepts up to ${REORDER_MAX_IDS} ids and refuses more`, () => {
    expect(reorderTodosRequestSchema.safeParse({ orderedIds: Array(REORDER_MAX_IDS).fill(id) }).success).toBe(true);
    expect(reorderTodosRequestSchema.safeParse({ orderedIds: Array(REORDER_MAX_IDS + 1).fill(id) }).success).toBe(
      false,
    );
  });

  it("refuses an id longer than an ObjectId", () => {
    expect(reorderTodosRequestSchema.safeParse({ orderedIds: ["x".repeat(25)] }).success).toBe(false);
  });
});

describe("generate shopping list request", () => {
  it("refuses more excluded names than a list can have lines", () => {
    const excludedIngredientNames = Array.from({ length: SHOPPING_LIST_MAX_LINES + 1 }, (_, index) => `item ${index}`);
    expect(generateShoppingListRequestSchema.safeParse({ weekOf, excludedIngredientNames }).success).toBe(false);
  });

  it("refuses more overrides than a list can have lines", () => {
    const ingredientQuantityOverrides = Array.from({ length: SHOPPING_LIST_MAX_LINES + 1 }, (_, index) => ({
      name: `item ${index}`,
      quantity: "1",
    }));
    expect(generateShoppingListRequestSchema.safeParse({ weekOf, ingredientQuantityOverrides }).success).toBe(false);
  });

  it("refuses an override longer than a store quantity", () => {
    const ingredientQuantityOverrides = [{ name: "milk", quantity: "9".repeat(STORE_QUANTITY_MAX_LENGTH + 1) }];
    expect(generateShoppingListRequestSchema.safeParse({ weekOf, ingredientQuantityOverrides }).success).toBe(false);
  });

  it("accepts the item key of the longest valid ingredient name, even one lowercasing makes longer", () => {
    const name = "İ".repeat(INGREDIENT_NAME_MAX_LENGTH);
    expect(ingredientInputSchema.safeParse({ name, quantity: "1", storeQuantity: "1" }).success).toBe(true);
    const itemKey = groceryItemKey(name);
    expect(itemKey.length).toBeGreaterThan(INGREDIENT_NAME_MAX_LENGTH);
    expect(
      generateShoppingListRequestSchema.safeParse({
        weekOf,
        excludedIngredientNames: [itemKey],
        ingredientQuantityOverrides: [{ name: itemKey, quantity: "2" }],
      }).success,
    ).toBe(true);
  });
});

describe("bucket request", () => {
  it("trims the name and refuses one of only spaces", () => {
    expect(createBucketRequestSchema.parse({ name: "  Errands ", color: "#112233" }).name).toBe("Errands");
    expect(createBucketRequestSchema.safeParse({ name: "   ", color: "#112233" }).success).toBe(false);
  });
});

describe("recipe type", () => {
  const recipe = { name: "Soup", servings: 4, instructions: [], ingredients: [] };

  it("takes a meal, a side or a dessert", () => {
    for (const slot of ["breakfast", "lunch", "dinner", "side", "dessert", null]) {
      expect(createRecipeRequestSchema.safeParse({ ...recipe, slot }).success).toBe(true);
      expect(updateRecipeRequestSchema.safeParse({ slot }).success).toBe(true);
    }
    expect(createRecipeRequestSchema.safeParse({ ...recipe, slot: "snack" }).success).toBe(false);
  });

  // A side or dessert goes in a meal's slot, alongside the main.
  it("leaves a plan's rows to the meals", () => {
    const entry = { recipeId: id, weekOf, dayOfWeek: "monday", servingsPlanned: 2 };
    expect(createMealPlanEntryRequestSchema.safeParse({ ...entry, slot: "dinner" }).success).toBe(true);
    expect(createMealPlanEntryRequestSchema.safeParse({ ...entry, slot: "dessert" }).success).toBe(false);
    expect(updateMealPlanEntryRequestSchema.safeParse({ slot: "side" }).success).toBe(false);
  });
});

describe("servings", () => {
  it(`caps a new recipe at ${RECIPE_SERVINGS_MAX}`, () => {
    const recipe = { name: "Soup", instructions: [], ingredients: [] };
    expect(createRecipeRequestSchema.safeParse({ ...recipe, servings: RECIPE_SERVINGS_MAX }).success).toBe(true);
    expect(createRecipeRequestSchema.safeParse({ ...recipe, servings: RECIPE_SERVINGS_MAX + 1 }).success).toBe(false);
  });

  // The server checks these against saved values, which a schema can't see:
  // a count saved before the cap must still round-trip.
  it("leaves an edit's and a plan's servings to servingsCeiling", () => {
    const over = RECIPE_SERVINGS_MAX + 50;
    expect(updateRecipeRequestSchema.safeParse({ servings: over }).success).toBe(true);
    expect(updateMealPlanEntryRequestSchema.safeParse({ servingsPlanned: over }).success).toBe(true);
    expect(
      createMealPlanEntryRequestSchema.safeParse({
        recipeId: id,
        weekOf,
        dayOfWeek: "monday",
        slot: "dinner",
        servingsPlanned: over,
      }).success,
    ).toBe(true);
  });

  it("is the cap, or the most a saved value holds", () => {
    expect(servingsCeiling()).toBe(RECIPE_SERVINGS_MAX);
    expect(servingsCeiling(4, null, undefined)).toBe(RECIPE_SERVINGS_MAX);
    expect(servingsCeiling(150)).toBe(150);
    expect(servingsCeiling(4, 150, 120)).toBe(150);
  });
});
