/**
 * Every string the app takes from Kroger's own vocabulary, in one file
 * (Phase 5 open question 7): taxonomy strings only, never products, prices or
 * stores. To back out of committing them, move this file out of the repo and
 * point `kroger-vocabulary.test.ts` at invented tables.
 *
 * The app reads these at runtime: `stores.ts` for which stores can be
 * chosen, and the deal math (`deals.ts`) for labels, categories and stock
 * levels. Tests and the fake catalog use invented strings, and take Kroger's
 * from here rather than writing them out; only `kroger-vocabulary.test.ts`,
 * which checks these tables, spells them. The values are T1's survey of
 * 2026-12-02.
 */
import type { ProductTag } from "./product-tags";
import type { ProductTypeKey } from "./product-types";

/**
 * The chain codes the Locations API returns (`chain`), as T1's survey found
 * them on 2026-12-02, with the banners their store names start with
 * ("<Banner> - <store>"). `krogerCart: false` marks a chain whose stores
 * can't use a Kroger cart, so they're never offered (open question 8).
 *
 * Used only to decide which stores can be chosen (`isChoosableKrogerChain` in
 * stores.ts) and to check `KROGER_STORE_NAMES`. Store names are always shown
 * as Kroger returns them, never through this table. A chain not listed here
 * can be chosen: a banner Kroger adds later shouldn't lock its shoppers out.
 */
export const KROGER_CHAINS: Readonly<Record<string, { banners: readonly string[]; krogerCart: boolean }>> = {
  KROGER: { banners: ["Kroger"], krogerCart: true },
  HART: { banners: ["Harris Teeter"], krogerCart: false },
  QFC: { banners: ["Quality Food Center"], krogerCart: true },
  DILLONS: { banners: ["Dillons", "Dillons Marketplace"], krogerCart: true },
  FRYS: { banners: ["Fry's Food And Drug", "Fry's Mercado"], krogerCart: true },
  KINGSOOPERS: { banners: ["King Soopers"], krogerCart: true },
  MARIANOS: { banners: ["Marianos"], krogerCart: true },
  SMITHS: { banners: ["Smith's", "Smith's Express", "Smith's Marketplace"], krogerCart: true },
  BAKERS: { banners: ["Baker's"], krogerCart: true },
  FRED: { banners: ["Fred Meyer"], krogerCart: true },
  "PICK N SAVE": { banners: ["Pick n Save"], krogerCart: true },
  FOOD4LESS: { banners: ["Food 4 Less"], krogerCart: true },
  CITYMARKET: { banners: ["City Market"], krogerCart: true },
  RALPHS: { banners: ["Ralphs", "Ralphs Fresh Fare"], krogerCart: true },
  "METRO MARKET": { banners: ["Metro Market"], krogerCart: true },
  GERBES: { banners: ["Gerbes"], krogerCart: true },
};

/**
 * `manufacturerDeclarations` → our tags (T4's `productTags`). A tag is
 * present when the product declares every string of one of its lists:
 * "nut-free" needs both peanut and tree-nut declarations. Declarations are
 * compared as Kroger spells them, ignoring case and runs of spaces.
 *
 * `organic` and `nonGmo` also come from the claim fields below.
 * `glutenFree` also needs no allergen that contains gluten.
 */
export const KROGER_DECLARATION_TAGS: Readonly<Record<ProductTag, readonly (readonly string[])[]>> = {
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
};

/** `organicClaimName` values that mean the product claims to be organic. ("NO" and missing don't.) */
export const KROGER_ORGANIC_CLAIMS: readonly string[] = [
  "ORGANIC CLAIM AND PRINTED ON PACKAGE",
  "ORGANIC CLAIM AND NOT PRINTED ON PACKAGE",
];

/**
 * `nonGmoClaimName` values that mean a non-GMO claim. "Made with 99% non-GMO
 * ingredients" isn't one: it says some ingredients may be.
 */
export const KROGER_NON_GMO_CLAIMS: readonly string[] = ["PRODUCT LABELED WITH NON-GMO CLAIM"];

/**
 * Allergen names that mean gluten. Oats are left out: gluten-free oats are
 * labeled with oats. Compared ignoring case, runs of spaces and a final
 * period, since Kroger writes "Barley  and Barley Products" with two spaces.
 */
export const KROGER_GLUTEN_ALLERGENS: readonly string[] = [
  "Wheat and Their Derivatives",
  "Cereals and Their Derivatives",
  "Barley and Barley Products",
  "Other Gluten Containing Grain And Gluten Containing Grain Products",
];

/** The allergen level that means the product has it. "May contain" and the rest don't count. */
export const KROGER_CONTAINS_LEVEL = "Contains";

/**
 * `categories` → a product type, for products whose own name has none
 * (`productTypeForProduct`). Only categories that hold one type: "Meat &
 * Seafood", "Dairy" and "Pasta, Sauces, Grain" span several, so they stay
 * unmapped, as do the non-food ones.
 */
export const KROGER_CATEGORY_TYPES: Readonly<Record<string, ProductTypeKey>> = {
  Produce: "produce",
  Beverages: "beverage",
  Snacks: "snack",
  Candy: "snack",
};

/**
 * `items[].inventory.stockLevel` values the deal math reads: an out-of-stock
 * product is never a deal, and a low one gets a note. Any other value (or
 * none) is taken as in stock.
 */
export const KROGER_STOCK_LEVELS = {
  low: "LOW",
  out: "TEMPORARILY_OUT_OF_STOCK",
} as const;
