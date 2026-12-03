import { describe, expect, it } from "vitest";

import { productTags, productTypeForProduct } from "../src/deals";
import { findStoresQuerySchema, setKrogerStoreRequestSchema } from "../src/kroger";
import {
  KROGER_CATEGORY_TYPES,
  KROGER_CHAINS,
  KROGER_CONTAINS_LEVEL,
  KROGER_DECLARATION_TAGS,
  KROGER_GLUTEN_ALLERGENS,
  KROGER_NON_GMO_CLAIMS,
  KROGER_ORGANIC_CLAIMS,
  KROGER_STOCK_LEVELS,
} from "../src/kroger-vocabulary";
import { PRODUCT_TAGS, type ProductTag } from "../src/product-tags";
import { PRODUCT_TYPES } from "../src/product-types";
import { isChoosableKrogerChain, isKroger, KROGER_GENERIC_BANNERS, storeKey } from "../src/stores";

/*
 * The one test that reads Kroger's own strings (open question 7). The deal
 * tables are pinned to T1's survey of 2026-12-02, so a change to one, or a
 * typo that would silently stop a tag, shows up here and in review.
 */

describe("KROGER_CHAINS", () => {
  const generic = new Set(KROGER_GENERIC_BANNERS.map(storeKey));

  it("covers each Kroger-cart chain's banners with isKroger, or names them a generic banner left out on purpose", () => {
    for (const [chain, { banners, krogerCart }] of Object.entries(KROGER_CHAINS)) {
      if (!krogerCart) continue;
      expect(banners.length, chain).toBeGreaterThan(0);
      for (const banner of banners) {
        expect(isKroger(banner) || generic.has(storeKey(banner)), `${chain}: ${banner}`).toBe(true);
      }
    }
  });

  it("never takes a banner whose cart isn't Kroger's for Kroger", () => {
    const others = Object.entries(KROGER_CHAINS).filter(([, chain]) => !chain.krogerCart);
    expect(others.length).toBeGreaterThan(0);
    for (const [chain, { banners }] of others) {
      for (const banner of banners) expect(isKroger(banner), `${chain}: ${banner}`).toBe(false);
    }
  });

  it("generic banners stay out of isKroger", () => {
    for (const banner of KROGER_GENERIC_BANNERS) expect(isKroger(banner), banner).toBe(false);
  });
});

describe("isChoosableKrogerChain", () => {
  it("refuses only the chains whose cart isn't Kroger's, and allows one it doesn't know", () => {
    for (const [chain, { krogerCart }] of Object.entries(KROGER_CHAINS)) {
      expect(isChoosableKrogerChain(chain), chain).toBe(krogerCart);
    }
    expect(isChoosableKrogerChain("EXAMPLE")).toBe(true);
    expect(isChoosableKrogerChain("constructor")).toBe(true);
  });
});

describe("store lookup contracts", () => {
  it("takes a five-digit ZIP, trimmed, and nothing else", () => {
    expect(findStoresQuerySchema.parse({ zip: " 00001 " })).toEqual({ zip: "00001" });
    for (const zip of ["0001", "000001", "0000a", "00001-1234", "", undefined, ["00001", "00002"]]) {
      const parsed = findStoresQuerySchema.safeParse({ zip });
      expect(parsed.success, JSON.stringify(zip)).toBe(false);
    }
    expect(findStoresQuerySchema.safeParse({ zip: "1234" }).error?.issues[0]?.message).toBe("Enter a 5-digit ZIP code");
  });

  it("takes an eight-digit store id and no other field", () => {
    expect(setKrogerStoreRequestSchema.safeParse({ locationId: "00000001" }).success).toBe(true);
    for (const body of [{ locationId: "0000000A" }, { locationId: "1" }, {}, { locationId: "00000001", name: "x" }]) {
      expect(setKrogerStoreRequestSchema.safeParse(body).success, JSON.stringify(body)).toBe(false);
    }
  });
});

describe("the deal tables", () => {
  const labels = (declarations: string[]) => ({
    labels: { organicClaim: null, nonGmoClaim: null, declarations, allergens: [] },
  });

  it("pins the declarations each tag takes", () => {
    expect(KROGER_DECLARATION_TAGS).toEqual({
      glutenFree: [["Gluten Free"]],
      organic: [["Organic"]],
      nonGmo: [["GMO Free"]],
      dairyFree: [["Dairy Free"]],
      vegan: [["Vegan"]],
      vegetarian: [["Vegetarian"]],
      nutFree: [["Free from Peanuts", "Tree Nuts Free"]],
      kosher: [["Kosher"]],
      lowSodium: [["Low Sodium"], ["No Sodium"]],
      noSugarAdded: [["No Sugar"]],
    });
  });

  it("covers every tag, and each alternative gives its tag and no other", () => {
    expect(Object.keys(KROGER_DECLARATION_TAGS).sort()).toEqual(PRODUCT_TAGS.map(({ key }) => key).sort());
    for (const [tag, alternatives] of Object.entries(KROGER_DECLARATION_TAGS) as [ProductTag, string[][]][]) {
      expect(alternatives.length, tag).toBeGreaterThan(0);
      for (const all of alternatives) {
        expect(all.length, tag).toBeGreaterThan(0);
        for (const declaration of all) expect(declaration, tag).toBe(declaration.trim());
        expect(productTags(labels([...all])), `${tag}: ${all.join(" + ")}`).toEqual([tag]);
      }
    }
  });

  it("needs both nut declarations for nut-free", () => {
    for (const declaration of KROGER_DECLARATION_TAGS.nutFree[0]) {
      expect(productTags(labels([declaration])), declaration).toEqual([]);
    }
  });

  it("pins the claims, the gluten allergens and the level that means contains", () => {
    expect(KROGER_ORGANIC_CLAIMS).toEqual([
      "ORGANIC CLAIM AND PRINTED ON PACKAGE",
      "ORGANIC CLAIM AND NOT PRINTED ON PACKAGE",
    ]);
    expect(KROGER_NON_GMO_CLAIMS).toEqual(["PRODUCT LABELED WITH NON-GMO CLAIM"]);
    expect(KROGER_GLUTEN_ALLERGENS).toEqual([
      "Wheat and Their Derivatives",
      "Cereals and Their Derivatives",
      "Barley and Barley Products",
      "Other Gluten Containing Grain And Gluten Containing Grain Products",
    ]);
    expect(KROGER_CONTAINS_LEVEL).toBe("Contains");
  });

  it("maps categories only to known product types", () => {
    const known = new Set<string>(PRODUCT_TYPES.map(({ key }) => key));
    expect(Object.keys(KROGER_CATEGORY_TYPES)).toEqual(["Produce", "Beverages", "Snacks", "Candy"]);
    for (const [category, type] of Object.entries(KROGER_CATEGORY_TYPES)) {
      expect(known.has(type), category).toBe(true);
      expect(productTypeForProduct("example root", [category]), category).toBe(type);
    }
  });

  it("pins the stock levels the deal math reads", () => {
    expect(KROGER_STOCK_LEVELS).toEqual({ low: "LOW", out: "TEMPORARILY_OUT_OF_STOCK" });
  });
});
