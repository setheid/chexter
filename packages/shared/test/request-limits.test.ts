import { describe, expect, it } from "vitest";
import {
  createBucketRequestSchema,
  generateShoppingListRequestSchema,
  INGREDIENT_NAME_MAX_LENGTH,
  normalizeIngredientName,
  ingredientInputSchema,
  REORDER_MAX_IDS,
  reorderTodosRequestSchema,
  SHOPPING_LIST_MAX_LINES,
  STORE_QUANTITY_MAX_LENGTH,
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

  it("accepts the normalized name of the longest valid ingredient name, even one lowercasing makes longer", () => {
    const name = "İ".repeat(INGREDIENT_NAME_MAX_LENGTH);
    expect(ingredientInputSchema.safeParse({ name, quantity: "1", bestStore: null, storeQuantity: "1" }).success).toBe(
      true,
    );
    const normalized = normalizeIngredientName(name);
    expect(normalized.length).toBeGreaterThan(INGREDIENT_NAME_MAX_LENGTH);
    expect(
      generateShoppingListRequestSchema.safeParse({
        weekOf,
        excludedIngredientNames: [normalized],
        ingredientQuantityOverrides: [{ name: normalized, quantity: "2" }],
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
