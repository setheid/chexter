import { describe, expect, it } from "vitest";

import {
  aggregateShoppingList,
  formatNumber,
  isPackagedUnit,
  mergeScaledQuantities,
  renderQuantity,
  scaleStoreQuantity,
  type ShoppingSource,
} from "@todo-app/shared";

function line(name: string, bestStore: string | null, storeQuantity: string) {
  return { name, bestStore, storeQuantity };
}

describe("formatNumber", () => {
  it("renders whole numbers without decimals", () => {
    expect(formatNumber(3)).toBe("3");
  });

  it("trims trailing zeros from fractional values", () => {
    expect(formatNumber(1.5)).toBe("1.5");
    expect(formatNumber(1.25)).toBe("1.25");
    expect(formatNumber(2.1)).toBe("2.1");
  });
});

describe("isPackagedUnit", () => {
  it("recognizes packaged/discrete units (PRD §5 step 6)", () => {
    for (const unit of [
      "bag",
      "box",
      "can",
      "jar",
      "bottle",
      "bunch",
      "head",
      "clove",
      "loaf",
      "stick",
      "dozen",
      "block",
    ]) {
      expect(isPackagedUnit(unit)).toBe(true);
    }
  });

  it("treats weight/volume units as continuous", () => {
    for (const unit of ["lbs", "oz", "cup", "g", "ml", "tbsp", "tsp", "pinch"]) {
      expect(isPackagedUnit(unit)).toBe(false);
    }
  });

  it("treats any unrecognized unit as discrete/packaged", () => {
    expect(isPackagedUnit("sprigs")).toBe(true);
    expect(isPackagedUnit("carton")).toBe(true);
  });
});

describe("scaleStoreQuantity", () => {
  it("scales a parseable divisible amount proportionally (PRD: 2 lbs -> 3 lbs at 1.5x)", () => {
    const scaled = scaleStoreQuantity("2 lbs", 1.5);
    expect(renderQuantity(scaled)).toBe("3 lbs");
  });

  it("parses fractions (PRD §5 step 3)", () => {
    expect(renderQuantity(scaleStoreQuantity("1/2 cup", 2))).toBe("1 cup");
  });

  it("parses mixed numbers (PRD §5 step 3)", () => {
    expect(renderQuantity(scaleStoreQuantity("1 1/2 lbs", 2))).toBe("3 lbs");
  });

  it("parses the article a/an as 1 (PRD §5 step 3)", () => {
    expect(renderQuantity(scaleStoreQuantity("a bunch", 1))).toBe("1 bunch");
    expect(renderQuantity(scaleStoreQuantity("an onion", 2))).toBe("2 onion");
  });

  it("treats a bare unit with no number as 1", () => {
    expect(renderQuantity(scaleStoreQuantity("pinch", 1.2))).toBe("1.2 pinch");
  });

  it("defers packaging round-up rather than rounding eagerly", () => {
    // Half a bag on its own still renders as a whole bag...
    const scaled = scaleStoreQuantity("1 bag", 0.5);
    expect(scaled.numeric).toBe(0.5);
    expect(scaled.packaged).toBe(true);
    expect(renderQuantity(scaled)).toBe("1 bag");
  });

  it("rounds up packaged amounts at render time", () => {
    expect(renderQuantity(scaleStoreQuantity("1 bag", 1.5))).toBe("2 bag");
  });

  it("rounds a discrete worked example (PRD: 2 blocks tofu at 1.5x)", () => {
    expect(renderQuantity(scaleStoreQuantity("1 block", 1.5))).toBe("2 block");
  });
});

describe("mergeScaledQuantities", () => {
  it("sums matching divisible units", () => {
    const merged = mergeScaledQuantities(scaleStoreQuantity("2 lbs", 1), scaleStoreQuantity("1 lbs", 1));
    expect(renderQuantity(merged)).toBe("3 lbs");
  });

  it("sums fractional packages BEFORE rounding up (packaging edge case)", () => {
    // Two recipes each needing half a bag must total one bag, not two.
    const merged = mergeScaledQuantities(scaleStoreQuantity("1 bag", 0.5), scaleStoreQuantity("1 bag", 0.5));
    expect(renderQuantity(merged)).toBe("1 bag");
  });

  it("rounds the summed package total up when it lands on a fraction", () => {
    // 0.5 + 0.75 = 1.25 bags -> round up to 2 bags once, at the end.
    const merged = mergeScaledQuantities(scaleStoreQuantity("1 bag", 0.5), scaleStoreQuantity("1 bag", 0.75));
    expect(renderQuantity(merged)).toBe("2 bag");
  });

  it("concatenates mismatched units (unit-aware reconciliation is v2)", () => {
    const merged = mergeScaledQuantities(scaleStoreQuantity("8 oz", 1), scaleStoreQuantity("1 lbs", 1));
    expect(renderQuantity(merged)).toBe("8 oz + 1 lbs");
  });

  it("chains multiple mismatched units without losing earlier parts", () => {
    let merged = mergeScaledQuantities(scaleStoreQuantity("8 oz", 1), scaleStoreQuantity("1 lbs", 1));
    merged = mergeScaledQuantities(merged, scaleStoreQuantity("2 cup", 1));
    expect(renderQuantity(merged)).toBe("8 oz + 1 lbs + 2 cup");
  });

  it("merges case-insensitive matching units", () => {
    const merged = mergeScaledQuantities(scaleStoreQuantity("1 Bag", 1), scaleStoreQuantity("1 bag", 1));
    expect(renderQuantity(merged)).toBe("2 Bag");
  });
});

describe("aggregateShoppingList", () => {
  it("merges the same ingredient across recipes by item key (case-insensitive)", () => {
    const sources: ShoppingSource[] = [
      { recipeId: "r1", factor: 1, ingredients: [line("Chicken thighs", "Kroger", "2 lbs")] },
      { recipeId: "r2", factor: 1, ingredients: [line("chicken THIGHS", null, "1 lbs")] },
    ];

    const lines = aggregateShoppingList(sources);
    expect(lines).toHaveLength(1);
    expect(lines[0].display).toBe("3 lbs");
    expect(lines[0].detail).toBe("3 lbs · Kroger");
  });

  it("scales by servingsPlanned / recipe.servings (PRD example)", () => {
    // 1.5x servings: "2 lbs" -> "3 lbs".
    const lines = aggregateShoppingList([
      { recipeId: "r3", factor: 1.5, ingredients: [line("Chicken thighs", null, "2 lbs")] },
    ]);
    expect(lines[0].detail).toBe("3 lbs");
  });

  it("does not over-count whole packages when split across recipes", () => {
    const sources: ShoppingSource[] = [
      { recipeId: "r4", factor: 0.5, ingredients: [line("Tortillas", "Aldi", "1 bag")] },
      { recipeId: "r5", factor: 0.5, ingredients: [line("Tortillas", "Aldi", "1 bag")] },
    ];

    const lines = aggregateShoppingList(sources);
    expect(lines).toHaveLength(1);
    expect(lines[0].display).toBe("1 bag");
  });

  it("keeps distinct ingredients separate and carries best store", () => {
    const lines = aggregateShoppingList([
      {
        recipeId: "r17",
        factor: 1,
        ingredients: [line("Eggs", "Whole Foods", "1 dozen"), line("Milk", null, "1 carton")],
      },
    ]);

    const byName = Object.fromEntries(lines.map((entry) => [entry.itemKey, entry]));
    expect(Object.keys(byName).sort()).toEqual(["egg", "milk"]);
    expect(byName.egg.detail).toBe("1 dozen · Whole Foods");
    expect(byName.milk.detail).toBe("1 carton");
  });

  it("backfills bestStore from a later occurrence when the first is missing", () => {
    const lines = aggregateShoppingList([
      { recipeId: "r6", factor: 1, ingredients: [line("Onion", null, "1 each")] },
      { recipeId: "r7", factor: 1, ingredients: [line("onion", "Aldi", "1 each")] },
    ]);

    expect(lines[0].bestStore).toBe("Aldi");
    expect(lines[0].display).toBe("2 each");
  });

  it("merges a mix of whole numbers, fractions, and mixed numbers for one ingredient (PRD worked example)", () => {
    // Ground turkey: recipe base 6, planned 4 + 6, storeQuantity "1 lbs" -> 1.67 lbs.
    const lines = aggregateShoppingList([
      { recipeId: "r8", factor: 4 / 6, ingredients: [line("Ground turkey", null, "1 lbs")] },
      { recipeId: "r9", factor: 1, ingredients: [line("Ground turkey", null, "1 lbs")] },
    ]);
    expect(lines[0].display).toBe("1.67 lbs");
  });

  it("caps a bulk pantry staple at the largest single-recipe request instead of summing", () => {
    const lines = aggregateShoppingList([
      { recipeId: "r10", factor: 1, ingredients: [{ ...line("Chili powder", null, "1 jar"), bulk: true }] },
      { recipeId: "r11", factor: 1, ingredients: [{ ...line("chili powder", null, "1 jar"), bulk: true }] },
      { recipeId: "r12", factor: 1, ingredients: [{ ...line("Chili Powder", null, "1 jar"), bulk: true }] },
    ]);
    expect(lines).toHaveLength(1);
    expect(lines[0].display).toBe("1 jar");
  });

  it("still bumps a bulk ingredient up when a single recipe needs more than one package", () => {
    const lines = aggregateShoppingList([
      { recipeId: "r13", factor: 1, ingredients: [{ ...line("Olive oil", null, "1 bottle"), bulk: true }] },
      { recipeId: "r14", factor: 2, ingredients: [{ ...line("Olive oil", null, "1 bottle"), bulk: true }] },
    ]);
    expect(lines[0].display).toBe("2 bottle");
  });

  it("sums non-bulk ingredients as before even when other lines are bulk", () => {
    const lines = aggregateShoppingList([
      {
        recipeId: "r15",
        factor: 1,
        ingredients: [{ ...line("Flour", null, "1 lbs") }, { ...line("Salt", null, "1 jar"), bulk: true }],
      },
      {
        recipeId: "r16",
        factor: 1,
        ingredients: [{ ...line("Flour", null, "1 lbs") }, { ...line("Salt", null, "1 jar"), bulk: true }],
      },
    ]);
    const byName = Object.fromEntries(lines.map((entry) => [entry.itemKey, entry]));
    expect(byName.flour.display).toBe("2 lbs");
    expect(byName.salt.display).toBe("1 jar");
  });
});
