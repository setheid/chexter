import { describe, expect, it } from "vitest";

import type { PurchaseItem } from "@todo-app/shared/purchases";

import { itemStores } from "../src/lib/itemStores";
import {
  addTarget,
  combineTarget,
  matchesQuery,
  productTypeName,
  purchaseSummary,
  relativeDay,
  sortItems,
  uniqueNames,
} from "../src/lib/purchaseSummary";

const TODAY = "2026-11-25";

/** Noon on a local day, so the local calendar day is that day in any zone. */
function at(year: number, month: number, day: number): string {
  return new Date(year, month - 1, day, 12).toISOString();
}

function item(fields: Partial<PurchaseItem> = {}): PurchaseItem {
  return {
    itemKey: "chicken thigh",
    displayName: "Chicken thighs",
    productTypeKey: "chicken",
    totalPurchases: 25,
    monthly: [{ month: "2026-11", count: 2 }],
    firstPurchasedAt: at(2025, 2, 1),
    lastPurchasedAt: at(2026, 11, 11),
    products: [],
    last30Count: 2,
    stapleScore: 9.1,
    lapsed: false,
    usualBrand: "Simple Truth",
    ...fields,
  };
}

describe("relativeDay", () => {
  it.each([
    [at(2026, 11, 25), "today"],
    [at(2026, 11, 24), "yesterday"],
    [at(2026, 11, 20), "5 days ago"],
    [at(2026, 11, 18), "last week"],
    [at(2026, 11, 11), "2 weeks ago"],
    [at(2026, 10, 26), "last month"],
    [at(2026, 8, 19), "3 months ago"],
    [at(2025, 11, 1), "last year"],
    [at(2023, 6, 1), "3 years ago"],
  ])("%s is %s", (iso, expected) => {
    expect(relativeDay(iso, TODAY)).toBe(expected);
  });

  it("says today for a purchase a little ahead of this machine's clock", () => {
    expect(relativeDay(at(2026, 11, 26), TODAY)).toBe("today");
  });
});

describe("purchaseSummary", () => {
  it("reads count, recency and usual brand", () => {
    expect(purchaseSummary(item(), TODAY)).toBe("Bought 25× · most recently 2 weeks ago · usually Simple Truth");
  });

  it("leaves out the brand when there's no usual one", () => {
    expect(purchaseSummary(item({ usualBrand: null }), TODAY)).toBe("Bought 25× · most recently 2 weeks ago");
  });

  it("groups a big count's digits", () => {
    expect(purchaseSummary(item({ totalPurchases: 1284, lastPurchasedAt: at(2026, 11, 24) }), TODAY)).toBe(
      "Bought 1,284× · most recently yesterday · usually Simple Truth",
    );
  });

  it("never says 'last last week'", () => {
    expect(purchaseSummary(item({ lastPurchasedAt: at(2026, 11, 18) }), TODAY)).toContain("most recently last week");
  });
});

describe("productTypeName", () => {
  it("names a known type, shows an unknown key as it is, and nothing for none", () => {
    expect(productTypeName("sauce")).toBe("Sauces");
    expect(productTypeName("kombucha")).toBe("kombucha");
    expect(productTypeName(null)).toBeNull();
  });
});

describe("matchesQuery", () => {
  const withProducts = item({
    products: [{ upc: null, brand: "Kirkland Signature", description: null, count: 1, lastAt: at(2026, 10, 21) }],
  });

  it.each([
    ["", true],
    ["thigh", true],
    ["CHICKEN", true],
    ["simple", true],
    ["kirkland", true],
    ["  truth ", true],
    ["milk", false],
  ])("%j matches: %s", (query, expected) => {
    expect(matchesQuery(withProducts, query)).toBe(expected);
  });
});

describe("sortItems", () => {
  const milk = item({ itemKey: "milk", stapleScore: 8, lastPurchasedAt: at(2026, 11, 22) });
  const chicken = item({ stapleScore: 9 });
  const soap = item({ itemKey: "dish soap", stapleScore: 0.3, lastPurchasedAt: at(2026, 11, 24) });

  it("puts staples first, or the most recent first", () => {
    expect(sortItems([soap, milk, chicken], "staples").map(({ itemKey }) => itemKey)).toEqual([
      "chicken thigh",
      "milk",
      "dish soap",
    ]);
    expect(sortItems([chicken, milk, soap], "recent").map(({ itemKey }) => itemKey)).toEqual([
      "dish soap",
      "milk",
      "chicken thigh",
    ]);
  });
});

describe("combineTarget", () => {
  const sriracha = item({ itemKey: "sriracha", displayName: "Sriracha", totalPurchases: 1 });
  const hotSauce = item({ itemKey: "hot sauce", displayName: "Hot sauce", totalPurchases: 4 });
  const greenOnion = item({ itemKey: "green onion", displayName: "Green onion", totalPurchases: 12 });
  const items = [sriracha, hotSauce, greenOnion];
  const { keyOf } = itemStores([]);

  it("finds the existing item a new name belongs to", () => {
    expect(combineTarget(sriracha, "Hot sauce", items, keyOf)).toBe(hotSauce);
    // By key, not by text: "Scallions" is green onion.
    expect(combineTarget(sriracha, "Scallions", items, keyOf)).toBe(greenOnion);
  });

  it("is nothing for the item's own key, a new item, or an empty name", () => {
    expect(combineTarget(sriracha, "SRIRACHA", items, keyOf)).toBeNull();
    expect(combineTarget(sriracha, "Chili crisp", items, keyOf)).toBeNull();
    expect(combineTarget(sriracha, "  ", items, keyOf)).toBeNull();
  });

  it("follows the user's merges", () => {
    const setting = {
      store: null,
      displayName: null,
      productTypeKey: null,
      distinctFrom: [],
      products: [],
      updatedAt: null,
    };
    const merged = itemStores([{ ...setting, itemKey: "chili crisp", mergeInto: "hot sauce" }]);
    expect(combineTarget(sriracha, "Chili crisp", items, merged.keyOf)).toBe(hotSauce);
  });
});

describe("addTarget", () => {
  const renamed = item({ itemKey: "cholula", displayName: "Hot sauce" });
  const milk = item({ itemKey: "milk", displayName: "Milk" });
  const { keyOf } = itemStores([]);

  it("names a renamed item picked by its name, case aside", () => {
    expect(addTarget("Hot sauce", [renamed, milk], keyOf)).toBe("cholula");
    expect(addTarget("  hot SAUCE ", [renamed, milk], keyOf)).toBe("cholula");
  });

  it("leaves it to the server when the name keys to a listed item, or to none", () => {
    expect(addTarget("Milk", [renamed, milk], keyOf)).toBeUndefined();
    const hotSauce = item({ itemKey: "hot sauce", displayName: "Hot sauce" });
    expect(addTarget("Hot sauce", [renamed, hotSauce], keyOf)).toBeUndefined();
    expect(addTarget("Bread", [renamed, milk], keyOf)).toBeUndefined();
    expect(addTarget("  ", [renamed, milk], keyOf)).toBeUndefined();
  });
});

describe("uniqueNames", () => {
  it("lists each name once, case aside, first seen first", () => {
    const items = [
      item({ itemKey: "cholula", displayName: "Hot sauce" }),
      item({ itemKey: "milk", displayName: "Milk" }),
      item({ itemKey: "hot sauce", displayName: "hot sauce" }),
    ];
    expect(uniqueNames(items)).toEqual(["Hot sauce", "Milk"]);
  });
});
