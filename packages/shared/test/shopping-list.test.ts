import { describe, expect, it } from "vitest";

import {
  aggregateShoppingList,
  compareMealPlanEntries,
  groceryItemKey,
  groceryOccurrenceKey,
  manualOccurrenceKey,
  parseTypedQuantity,
  renderedAmount,
  scaleStoreQuantity,
  taskOccurrenceKey,
  type ShoppingSourceIngredient,
} from "../src";

function ingredient(name: string, storeQuantity: string, extra: Partial<ShoppingSourceIngredient> = {}) {
  return { name, bestStore: null, storeQuantity, ...extra };
}

describe("groceryItemKey", () => {
  it("is the normalized item", () => {
    expect(groceryItemKey("2 lbs boneless chicken thighs, diced")).toBe("chicken thigh");
    expect(groceryItemKey("Eggs")).toBe("egg");
  });

  it("keys a name that names no item by its trimmed, lowercased self", () => {
    expect(groceryItemKey("  2 LBS ")).toBe("2 lbs");
    expect(groceryItemKey("16 oz")).toBe("16 oz");
  });
});

describe("occurrence keys", () => {
  it("has one spelling per kind", () => {
    expect(groceryOccurrenceKey("2026-11-23", "chicken thigh")).toBe("week:2026-11-23:chicken thigh");
    expect(taskOccurrenceKey("507f1f77bcf86cd799439011")).toBe("task:507f1f77bcf86cd799439011");
    expect(manualOccurrenceKey("0b6c7a0e-2f6a-4f57-9d0a-3c1f0f7c2a11")).toBe(
      "manual:0b6c7a0e-2f6a-4f57-9d0a-3c1f0f7c2a11",
    );
  });
});

describe("aggregateShoppingList by item key", () => {
  it("merges two spellings of one item into one line, with the summed quantity and both recipes", () => {
    const lines = aggregateShoppingList([
      { recipeId: "bake", factor: 1, ingredients: [ingredient("Chicken thighs", "2 lbs")] },
      { recipeId: "stew", factor: 1, ingredients: [ingredient("chicken thigh", "1 lbs")] },
    ]);

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      name: "Chicken thighs",
      itemKey: "chicken thigh",
      quantity: { numeric: 3, unit: "lbs", packaged: false, displayOverride: null },
      recipeIds: ["bake", "stew"],
      display: "3 lbs",
    });
  });

  it("lists a recipe once when it has the item twice or is planned twice", () => {
    const lines = aggregateShoppingList([
      { recipeId: "tacos", factor: 1, ingredients: [ingredient("Onion", "1 each"), ingredient("onions", "1 each")] },
      { recipeId: "tacos", factor: 0.5, ingredients: [ingredient("Onion", "1 each")] },
    ]);

    expect(lines).toHaveLength(1);
    expect(lines[0].recipeIds).toEqual(["tacos"]);
    expect(lines[0].display).toBe("3 each");
  });

  it("keeps a name that names no item on its own line", () => {
    const lines = aggregateShoppingList([
      {
        recipeId: "odd",
        factor: 1,
        ingredients: [ingredient("2 lbs", "1 bag"), ingredient(" 2 LBS", "1 bag"), ingredient("16 oz", "1 bag")],
      },
    ]);

    expect(lines.map((line) => [line.itemKey, line.display])).toEqual([
      ["2 lbs", "2 bag"],
      ["16 oz", "1 bag"],
    ]);
  });

  it("treats an item as bulk when any spelling of it is marked bulk", () => {
    const lines = aggregateShoppingList([
      { recipeId: "chili", factor: 1, ingredients: [ingredient("Chili powder", "1 jar", { bulk: true })] },
      { recipeId: "tacos", factor: 1, ingredients: [ingredient("chili powders", "1 jar")] },
    ]);

    expect(lines).toHaveLength(1);
    expect(lines[0].itemKey).toBe("chili powder");
    expect(lines[0].display).toBe("1 jar");
  });

  it("keeps a mixed-unit line's parts", () => {
    const lines = aggregateShoppingList([
      { recipeId: "a", factor: 1, ingredients: [ingredient("Ground beef", "2 lbs")] },
      { recipeId: "b", factor: 1, ingredients: [ingredient("ground beef", "8 oz")] },
    ]);

    expect(lines[0].quantity.displayOverride).toBe("2 lbs + 8 oz");
    expect(lines[0].display).toBe("2 lbs + 8 oz");
  });
});

describe("renderedAmount", () => {
  it("is the amount the quantity renders with", () => {
    expect(renderedAmount(scaleStoreQuantity("1 bag", 1.25))).toBe(2);
    expect(renderedAmount(scaleStoreQuantity("1 lbs", 4 / 6))).toBe(0.67);
  });
});

describe("parseTypedQuantity", () => {
  it("reads one amount exactly as typed", () => {
    expect(parseTypedQuantity(" 1 1/2 lbs ")).toEqual({ numeric: 1.5, unit: "lbs", packaged: false });
    expect(parseTypedQuantity("1.555 lbs")).toEqual({ numeric: 1.555, unit: "lbs", packaged: false });
    expect(parseTypedQuantity("a bag")).toEqual({ numeric: 1, unit: "bag", packaged: true });
    expect(parseTypedQuantity("3")).toEqual({ numeric: 3, unit: "", packaged: true });
  });

  it("is null for anything that isn't one amount", () => {
    for (const typed of [
      "",
      "none",
      "skip",
      "bunch",
      "2 lbs + 8 oz",
      "1-2 lbs",
      "1/0 lbs",
      "0 lbs",
      "1/2 bag",
      "1.5",
    ]) {
      expect(parseTypedQuantity(typed), typed).toBeNull();
    }
  });
});

describe("compareMealPlanEntries", () => {
  function entry(id: string, dayOfWeek: "monday" | "tuesday" | "sunday", createdAt: string) {
    return { id, weekOf: "2026-06-29T00:00:00.000Z", dayOfWeek, createdAt };
  }

  it("orders by day of the week, then as added", () => {
    const entries = [
      entry("c", "sunday", "2026-06-01T00:00:00.000Z"),
      entry("b", "tuesday", "2026-06-02T00:00:00.000Z"),
      entry("e", "monday", "2026-06-03T00:00:00.000Z"),
      entry("d", "monday", "2026-06-03T00:00:00.000Z"),
      entry("a", "monday", "2026-06-02T00:00:00.000Z"),
    ];

    expect(entries.sort(compareMealPlanEntries).map((item) => item.id)).toEqual(["a", "d", "e", "b", "c"]);
  });
});
