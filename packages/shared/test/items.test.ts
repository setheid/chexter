import { afterEach, describe, expect, it, vi } from "vitest";

import * as shared from "../src";
import { ITEM_ALIASES, normalizeItem, NORMALIZED_INGREDIENT_NAME_MAX_LENGTH, splitBrand } from "../src";
import { PRODUCT_TYPE_BY_ITEM, PRODUCT_TYPES, productTypeKeyFor } from "../src/product-types";
import {
  KROGER_PRODUCT_TITLES,
  MUST_MATCH,
  MUST_NOT_MATCH,
  NO_ITEM_LINES,
  RECIPE_LINES,
  SEED_INGREDIENT_LINES,
  type ItemLine,
} from "./fixtures/item-lines";

const ALL_LINES: readonly ItemLine[] = [
  ...SEED_INGREDIENT_LINES,
  ...RECIPE_LINES,
  ...NO_ITEM_LINES,
  ...KROGER_PRODUCT_TITLES,
];

describe("fixture table", () => {
  it("covers every seed ingredient, at least 60 recipe lines and the 10 Kroger titles", () => {
    expect(SEED_INGREDIENT_LINES).toHaveLength(29);
    expect(RECIPE_LINES.length).toBeGreaterThanOrEqual(60);
    expect(KROGER_PRODUCT_TITLES).toHaveLength(10);
  });
});

describe("normalizeItem", () => {
  it.each(ALL_LINES)("%j is %j", (line, key) => {
    expect(normalizeItem(line)).toBe(key);
  });

  it.each(ALL_LINES)("is idempotent on %j", (line) => {
    const key = normalizeItem(line);
    expect(normalizeItem(key)).toBe(key);
  });

  it.each(MUST_MATCH)("gives one key for %j and the rest", (...lines) => {
    expect(new Set(lines.map(normalizeItem)).size).toBe(1);
  });

  it.each(MUST_NOT_MATCH)("keeps %j and %j apart", (left, right) => {
    expect(normalizeItem(left)).not.toBe(normalizeItem(right));
  });

  it.each([
    ["constructor", "constructor"],
    ["toString", "tostring"],
    ["__proto__", "proto"],
    ["hasOwnProperty", "hasownproperty"],
    ["valueOf", "valueof"],
  ])("reads %j as a title, not an Object.prototype key", (title, key) => {
    expect(normalizeItem(title)).toBe(key);
    expect(productTypeKeyFor(key)).toBeNull();
  });

  it("drops every leading amount", () => {
    expect(normalizeItem("2 3 eggs")).toBe("egg");
    expect(normalizeItem("1 2 cans of beans")).toBe("bean");
  });

  it("drops stray brackets", () => {
    expect(normalizeItem("x ) y")).toBe("x y");
    expect(normalizeItem("x ] y")).toBe("x y");
    expect(normalizeItem("eggs)")).toBe("egg");
  });

  it("reads ™ as a brand mark, not the letters TM", () => {
    expect(normalizeItem("Barilla™ Penne")).toBe("penne");
    expect(normalizeItem("ＢＡＲＩＬＬＡ™ Ｐｅｎｎｅ")).toBe("penne");
  });

  it("joins words with “&” as with “and”, but leaves a joined “&” alone", () => {
    expect(normalizeItem("Half & half")).toBe("half and half");
    expect(normalizeItem("M&M's")).toBe("m&m's");
  });

  describe("on adversarial input", () => {
    const inputs = [
      // Lowercases to two UTF-16 units.
      "İ".repeat(500),
      // NFKC turns one character into 18.
      "ﷺ".repeat(200),
      `${"ﷺ".repeat(13)} beans`,
      `${"ﷺ ".repeat(12)}tomatoes bag`,
      "½".repeat(500),
      "🍅".repeat(300),
      `x${"🍅".repeat(300)}`,
      `${"a".repeat(239)} tomatoes`,
      "( ".repeat(2000),
      "1 ".repeat(5000),
      `${"of ".repeat(2000)}beans`,
    ];

    it.each(inputs.map((input) => [input.slice(0, 24), input]))(
      "stays within the cap and is idempotent (%j…)",
      (_label, input) => {
        const key = normalizeItem(input);
        expect(key.length).toBeLessThanOrEqual(NORMALIZED_INGREDIENT_NAME_MAX_LENGTH);
        expect(normalizeItem(key)).toBe(key);
        // No half of a surrogate pair left at the cut.
        expect(key).not.toMatch(/[\uD800-\uDBFF]$/);
      },
    );
  });
});

describe("ITEM_ALIASES", () => {
  it.each(Object.entries(ITEM_ALIASES))("%j is %j, which is its own key", (from, to) => {
    expect(normalizeItem(from)).toBe(to);
    expect(normalizeItem(to)).toBe(to);
  });
});

describe("splitBrand", () => {
  it.each([
    [
      "Simple Truth Organic® 2% Reduced Fat Milk Half Gallon",
      "Simple Truth Organic",
      "2% Reduced Fat Milk Half Gallon",
    ],
    ["Kroger® Vitamin D Whole Milk Gallon", "Kroger", "Vitamin D Whole Milk Gallon"],
    ["Philadelphia™ Cream Cheese", "Philadelphia", "Cream Cheese"],
    // The brand is the text before the last mark.
    ["Kroger® Simple Truth™ Eggs", "Kroger Simple Truth", "Eggs"],
    // Kroger's own brands, unmarked.
    ["Kroger 1% Lowfat Chocolate Milk Half Gallon", "Kroger", "1% Lowfat Chocolate Milk Half Gallon"],
    ["SIMPLE TRUTH MILK", "SIMPLE TRUTH", "MILK"],
    ["Simple Truth Organic Eggs", "Simple Truth Organic", "Eggs"],
    // No brand: an unmarked name, a brand alone, a brand inside a longer word.
    ["Chicken thighs", null, "Chicken thighs"],
    ["Kroger", null, "Kroger"],
    ["Krogerville Farms Eggs", null, "Krogerville Farms Eggs"],
    ["® Eggs", null, "Eggs"],
    // A mark at the end: all brand, no rest (normalizeItem then uses the brand).
    ["Nutella®", "Nutella", ""],
  ])("%j is brand %j and %j", (text, brand, rest) => {
    expect(splitBrand(text)).toEqual({ brand, rest });
  });
});

describe("product types", () => {
  it.each(ALL_LINES.filter(([, key]) => key))("%j (%j) is %j", (_line, key, productType) => {
    expect(productTypeKeyFor(key)).toBe(productType);
  });

  it("uses the exact item before its last word", () => {
    expect(productTypeKeyFor("diced tomato")).toBe("canned");
    expect(productTypeKeyFor("roma tomato")).toBe("produce");
    expect(productTypeKeyFor("peanut butter")).toBe("condiment");
    expect(productTypeKeyFor("unsalted butter")).toBe("butter");
    expect(productTypeKeyFor("")).toBeNull();
  });

  it("uses the longest listed ending, not only the last word", () => {
    expect(productTypeKeyFor("red bell pepper")).toBe("produce");
    expect(productTypeKeyFor("freshly cracked black pepper")).toBe("spice");
    expect(productTypeKeyFor("crushed red pepper flake")).toBe("spice");
    expect(productTypeKeyFor("spicy chicken sausage")).toBe("chicken");
    expect(productTypeKeyFor("fennel")).toBe("produce");
    expect(productTypeKeyFor("ground fennel")).toBe("spice");
    expect(productTypeKeyFor("fennel seed")).toBe("spice");
    expect(productTypeKeyFor("artichoke")).toBe("produce");
    expect(productTypeKeyFor("marinated artichoke")).toBe("canned");
    expect(productTypeKeyFor("unknown thing")).toBeNull();
  });

  it("has unique keys, and maps only item keys to listed types", () => {
    const typeKeys = PRODUCT_TYPES.map((type) => type.key);
    expect(new Set(typeKeys).size).toBe(typeKeys.length);
    for (const [item, type] of Object.entries(PRODUCT_TYPE_BY_ITEM)) {
      expect(typeKeys, item).toContain(type);
      // A key normalizeItem can't produce would never be looked up.
      expect(normalizeItem(item), item).toBe(item);
    }
  });

  it("has type keys that normalize to themselves, so a typed type (T5) finds its key", () => {
    for (const { key, label } of PRODUCT_TYPES) {
      expect(normalizeItem(key), key).toBe(key);
      expect(label).not.toBe("");
    }
    expect(normalizeItem("Pastas")).toBe("pasta");
  });

  it("isn't exported from the package index, so the entry chunk doesn't carry it", () => {
    expect("PRODUCT_TYPES" in shared).toBe(false);
    expect("productTypeKeyFor" in shared).toBe(false);
  });
});

describe("on Safari before 16.4, which can't parse lookbehind", () => {
  // The frontend builds for Safari 15.5 (vite.config.ts). A regex built at
  // runtime reaches the browser as written, so a lookbehind in one throws a
  // SyntaxError there the first time it is built. This stands in for that
  // engine: a RegExp that throws as Safari 15 does, and a fresh copy of the
  // module, so its patterns are built again with it. (A regex literal with
  // lookbehind would fail to parse; the frontend build refuses one.)
  const NativeRegExp = RegExp;
  const hasLookbehind = (pattern: unknown) =>
    /\(\?<[=!]/.test(pattern instanceof NativeRegExp ? pattern.source : String(pattern));
  const SafariRegExp = new Proxy(NativeRegExp, {
    construct(target, args: [unknown, string?], newTarget) {
      if (hasLookbehind(args[0])) throw new SyntaxError("Invalid regular expression: invalid group specifier name");
      return Reflect.construct(target, args, newTarget) as object;
    },
    apply(target, thisArg, args: [unknown, string?]) {
      if (hasLookbehind(args[0])) throw new SyntaxError("Invalid regular expression: invalid group specifier name");
      return Reflect.apply(target, thisArg, args) as unknown;
    },
  });

  const loadOnSafari = async () => {
    vi.resetModules();
    vi.stubGlobal("RegExp", SafariRegExp);
    return import("../src/items.js");
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("stands in for Safari: refuses a lookbehind, built with or without new", () => {
    vi.stubGlobal("RegExp", SafariRegExp);
    expect(() => new RegExp("(?<!a)b", "u")).toThrow(SyntaxError);
    expect(() => RegExp("(?<=a)b")).toThrow(SyntaxError);
    expect(new RegExp("(?<name>a)b").test("ab")).toBe(true);
  });

  it("gives every fixture line its key", async () => {
    const items = await loadOnSafari();
    for (const [line, key] of ALL_LINES) {
      expect(items.normalizeItem(line)).toBe(key);
    }
  });

  it("gives a grocery line its key", async () => {
    const items = await loadOnSafari();
    expect(items.groceryItemKey("2 lbs boneless chicken thighs, diced")).toBe("chicken thigh");
    expect(items.groceryItemKey("  2 LBS ")).toBe("2 lbs");
  });
});
