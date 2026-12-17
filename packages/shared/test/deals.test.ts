import { describe, expect, it } from "vitest";

import {
  ambiguousPairs,
  DEAL_INGREDIENT_TYPES,
  detectDeal,
  GOOD_THIS_WEEK_MAX,
  ingredientCounts,
  ingredientDeals,
  matchProductToItem,
  NO_STATED_END_DAYS,
  productBrand,
  productItemKey,
  productTags,
  productTypeForProduct,
  rankRecipesOnSale,
  RECIPE_TERMS_MAX,
  recipeDealsResponseSchema,
  searchTermFor,
  selectRecipeTerms,
  SHOW_SAVINGS,
  toDealProduct,
  type DealProduct,
  type ItemDeal,
  type ItemSettingLike,
} from "../src/deals";
import type { KrogerPrice, KrogerProduct } from "../src/kroger";
import {
  KROGER_CATEGORY_TYPES,
  KROGER_CONTAINS_LEVEL,
  KROGER_DECLARATION_TAGS,
  KROGER_GLUTEN_ALLERGENS,
  KROGER_NON_GMO_CLAIMS,
  KROGER_ORGANIC_CLAIMS,
  KROGER_STOCK_LEVELS,
} from "../src/kroger-vocabulary";
import { emptyProfile, productTypeRuleInputSchema, type Profile, type ProductTag } from "../src/profile";
import { expectedMatch, PRODUCT_MATCH_CASES, productMatchCategories } from "../src/product-matches";

// Kroger's strings come from the vocabulary tables, never written here: these
// tests check the logic, and kroger-vocabulary.test.ts checks the tables.
const declarationsFor = (tag: ProductTag, alternative = 0) => [...KROGER_DECLARATION_TAGS[tag][alternative]];
const categoryFor = (type: string) => Object.entries(KROGER_CATEGORY_TYPES).find(([, value]) => value === type)![0];
const PRODUCE = categoryFor("produce");

const NOW = new Date("2026-12-02T12:00:00.000Z");
const NEW_YORK = "America/New_York";
const DAY = 86_400_000;
const inDays = (days: number) => new Date(NOW.getTime() + days * DAY).toISOString();

let nextId = 1;

function product(overrides: Partial<KrogerProduct> & { description: string }): KrogerProduct {
  const id = String(nextId++).padStart(13, "0");
  return {
    productId: id,
    upc: id,
    brand: null,
    categories: [],
    size: "1 lb",
    soldBy: "UNIT",
    price: { regular: 4.29, promo: 3.49, effectiveAt: inDays(-3), expiresAt: inDays(4) },
    stockLevel: null,
    fulfillment: null,
    labels: { organicClaim: null, nonGmoClaim: null, declarations: [], allergens: [] },
    ...overrides,
  };
}

function labeled(labels: Partial<KrogerProduct["labels"]>): Pick<KrogerProduct, "labels"> {
  return { labels: { organicClaim: null, nonGmoClaim: null, declarations: [], allergens: [], ...labels } };
}

function profileWith(...rules: Parameters<typeof productTypeRuleInputSchema.parse>[0][]): Profile {
  return { ...emptyProfile(), productTypeRules: rules.map((rule) => productTypeRuleInputSchema.parse(rule)) };
}

describe("productTags", () => {
  it("tags each declaration as its tag, in PRODUCT_TAGS order", () => {
    for (const tag of ["kosher", "vegan", "vegetarian", "dairyFree", "lowSodium", "noSugarAdded"] as const) {
      expect(productTags(labeled({ declarations: declarationsFor(tag) })), tag).toEqual([tag]);
    }
    expect(productTags(labeled({ declarations: [...declarationsFor("vegan"), ...declarationsFor("kosher")] }))).toEqual(
      ["vegan", "kosher"],
    );
  });

  it("takes any alternative, and needs every declaration of one", () => {
    for (const alternative of KROGER_DECLARATION_TAGS.lowSodium.keys()) {
      expect(productTags(labeled({ declarations: declarationsFor("lowSodium", alternative) }))).toEqual(["lowSodium"]);
    }
    const nutFree = declarationsFor("nutFree");
    expect(nutFree.length).toBeGreaterThan(1);
    expect(productTags(labeled({ declarations: nutFree }))).toEqual(["nutFree"]);
    expect(productTags(labeled({ declarations: nutFree.slice(1) }))).toEqual([]);
  });

  it("compares declarations ignoring case and spacing", () => {
    const [vegan] = declarationsFor("vegan");
    expect(productTags(labeled({ declarations: [`  ${vegan.toUpperCase().replace(" ", "  ")} `] }))).toEqual(["vegan"]);
  });

  it("tags organic and non-GMO from a claim or a declaration", () => {
    for (const claim of KROGER_ORGANIC_CLAIMS) {
      expect(productTags(labeled({ organicClaim: claim }))).toEqual(["organic"]);
    }
    expect(productTags(labeled({ declarations: declarationsFor("organic") }))).toEqual(["organic"]);
    for (const claim of KROGER_NON_GMO_CLAIMS) {
      expect(productTags(labeled({ nonGmoClaim: claim }))).toEqual(["nonGmo"]);
    }
    expect(productTags(labeled({ declarations: declarationsFor("nonGmo") }))).toEqual(["nonGmo"]);
    // A claim field that says something else is no claim.
    expect(productTags(labeled({ organicClaim: "EXAMPLE NOT A CLAIM", nonGmoClaim: "EXAMPLE NOT A CLAIM" }))).toEqual(
      [],
    );
  });

  it("tags gluten-free only on the declaration with no allergen that contains gluten", () => {
    const declarations = declarationsFor("glutenFree");
    expect(productTags(labeled({ declarations }))).toEqual(["glutenFree"]);
    for (const name of KROGER_GLUTEN_ALLERGENS) {
      const contains = { name, level: KROGER_CONTAINS_LEVEL };
      expect(productTags(labeled({ declarations, allergens: [contains] })), name).toEqual([]);
      // Spelled with doubled spaces, another case and a final period, as Kroger sometimes does.
      const respelled = { name: `${name.toUpperCase().replace(" ", "  ")}.`, level: KROGER_CONTAINS_LEVEL };
      expect(productTags(labeled({ declarations, allergens: [respelled] })), name).toEqual([]);
      // Another level ("may contain", "free from") doesn't undo the declaration.
      expect(productTags(labeled({ declarations, allergens: [{ name, level: "Example level" }] }))).toEqual([
        "glutenFree",
      ]);
    }
    // An allergen with no declaration never makes a product gluten-free.
    expect(productTags(labeled({ allergens: [{ name: KROGER_GLUTEN_ALLERGENS[0], level: "Example level" }] }))).toEqual(
      [],
    );
  });

  it("tags nothing a product doesn't positively declare", () => {
    expect(productTags(labeled({}))).toEqual([]);
    expect(productTags(labeled({ declarations: ["Example Declaration"] }))).toEqual([]);
  });
});

describe("productItemKey and productTypeForProduct", () => {
  it("takes the brand off however it's written, then normalizes", () => {
    expect(productItemKey({ brand: "Example Farms", description: "Example Farms® Chicken Thighs" })).toBe(
      "chicken thigh",
    );
    expect(productItemKey({ brand: "Kroger", description: "Kroger Yellow Onions" })).toBe("yellow onion");
    expect(productItemKey({ brand: "Example Farms", description: "Example Farms Red Onions" })).toBe("red onion");
    expect(productItemKey({ brand: "example farms", description: "Example Farms Red Onions" })).toBe("red onion");
    // A brand that isn't at the start stays: it's part of the name.
    expect(productItemKey({ brand: "Onion", description: "Red Onion" })).toBe("red onion");
    expect(productItemKey({ brand: null, description: "Red Onions" })).toBe("red onion");
    // A brand that is the whole description leaves it.
    expect(productItemKey({ brand: "Example", description: "Example" })).toBe("example");
  });

  it("takes only a leading marked brand off, so a mark further in stays part of the name", () => {
    expect(
      productItemKey({
        brand: "Example Farms",
        description: "Example Farms Chicken Breasts with Example Rub® Seasoning",
      }),
    ).toBe("chicken breast");
    expect(productItemKey({ brand: "Example", description: "Example Chicken Tenders Crispy®" })).toBe(
      "chicken tenders crispy",
    );
    expect(productItemKey({ brand: null, description: "Chicken Tenders Crispy®" })).toBe("chicken tenders crispy");
    expect(productItemKey({ brand: "Example", description: "Example® Sample Rub™ Chicken Thighs" })).toBe(
      "sample rub chicken thigh",
    );
    // With no brand field, a mark alone doesn't end a brand: the name is kept whole.
    expect(productItemKey({ brand: null, description: "Chicken Thighs with Example Glaze™ Red Onions" })).toBe(
      "chicken thigh",
    );
    expect(productItemKey({ brand: null, description: "Example Farms® Chicken Thighs" })).toBe(
      "example farms chicken thigh",
    );
  });

  it("finds the brand a product is sold under: the field, else the one its description leads with", () => {
    expect(productBrand({ brand: "Example Farms", description: "Chicken Thighs" })).toBe("Example Farms");
    expect(productBrand({ brand: null, description: "Example Farms® Chicken Thighs" })).toBe("Example Farms");
    expect(productBrand({ brand: " ", description: "Example Farms™ Chicken Thighs" })).toBe("Example Farms");
    expect(productBrand({ brand: null, description: "Chicken Thighs" })).toBeNull();
    expect(productBrand({ brand: null, description: "Chicken Tenders Crispy®" })).toBeNull();
  });

  it("takes packaging and cut words off the end", () => {
    const cases: [string, string][] = [
      ["Boneless Skinless Chicken Breasts Family Pack", "chicken breast"],
      ["Baby Spinach 5 oz Clamshell", "baby spinach"],
      ["Grape Tomatoes 1 pt", "grape tomato"],
      ["Lean Ground Turkey 93/7", "lean ground turkey"],
      ["Cilantro Bunch", "cilantro"],
      ["Tomatoes on the Vine", "tomato"],
      ["Broccoli Crowns", "broccoli"],
      ["Pork Chops Bone-In Value Pack", "pork chop"],
      ["Chicken Thighs Bone In Skin On", "chicken thigh"],
      ["Chicken Drumsticks Skin-On", "chicken drumstick"],
      // An alias the tail hid applies once it's off.
      ["Scallions Bunch", "green onion"],
      ["Minced Beef Family Pack", "ground beef"],
      ["Pack", "pack"],
    ];
    for (const [description, key] of cases) expect(productItemKey({ brand: null, description }), description).toBe(key);
  });

  it("types a product by its item, else by a category that holds one type", () => {
    expect(productTypeForProduct("chicken thigh", [])).toBe("chicken");
    expect(productTypeForProduct("chicken thigh", [PRODUCE])).toBe("chicken");
    expect(productTypeForProduct("example root", [PRODUCE])).toBe("produce");
    expect(productTypeForProduct("example root", ["Example Aisle", PRODUCE])).toBe("produce");
    expect(productTypeForProduct("example root", ["Example Aisle"])).toBeNull();
    expect(productTypeForProduct("example root", [])).toBeNull();
    expect(productTypeForProduct("example root", ["constructor"])).toBeNull();
  });

  it("maps every category in the table to a known product type", () => {
    for (const [category, type] of Object.entries(KROGER_CATEGORY_TYPES)) {
      expect(productTypeForProduct("example root", [category]), category).toBe(type);
    }
  });

  it("adds the item, type and tags to a copy, leaving Kroger's record as it was", () => {
    const raw = product({ description: "Example® Red Onions", brand: "Example", categories: [PRODUCE] });
    const before = structuredClone(raw);
    const deal = toDealProduct(raw);
    expect(raw).toEqual(before);
    expect(deal).toMatchObject({ ...before, itemKey: "red onion", productTypeKey: "produce", tags: [] });
  });
});

describe("matchProductToItem: the relevance table", () => {
  it("has at least 60 invented titles", () => {
    expect(PRODUCT_MATCH_CASES.length).toBeGreaterThanOrEqual(60);
  });

  for (const testCase of PRODUCT_MATCH_CASES) {
    it(testCase.description, () => {
      const deal = toDealProduct(
        product({
          description: testCase.description,
          brand: testCase.brand,
          categories: productMatchCategories(testCase),
        }),
      );
      const results = Object.fromEntries(
        Object.keys(testCase.expect).map((itemKey) => [itemKey, matchProductToItem(itemKey, deal)]),
      );
      const expected = Object.fromEntries(
        Object.entries(testCase.expect).map(([itemKey, expectation]) => [itemKey, expectedMatch(expectation)]),
      );
      expect(results).toEqual(expected);
    });
  }

  it("uses the item's own type when the user gave it one", () => {
    const ramp = { itemKey: "wild ramp", productTypeKey: "produce" as const };
    expect(matchProductToItem("ramp", ramp, null)).toBe("close");
    expect(matchProductToItem("ramp", ramp, "produce")).toBe("close");
    expect(matchProductToItem("ramp", ramp, "spice")).toBeNull();
  });

  it("never matches an empty key", () => {
    expect(matchProductToItem("", { itemKey: "onion", productTypeKey: "produce" })).toBeNull();
    expect(matchProductToItem("onion", { itemKey: "", productTypeKey: "produce" })).toBeNull();
  });

  describe("ambiguous: where a missing type leaves it undecided (Phase 6 T10)", () => {
    it("is ambiguous for an untyped item the product's item doesn't end with, and close when it does", () => {
      expect(matchProductToItem("lamb shank", { itemKey: "lamb shank osso buco", productTypeKey: null })).toBe(
        "ambiguous",
      );
      expect(matchProductToItem("lamb shank", { itemKey: "lamb shank osso buco", productTypeKey: "beef" })).toBe(
        "ambiguous",
      );
      expect(matchProductToItem("lamb shank", { itemKey: "frozen lamb shank", productTypeKey: null })).toBe("close");
    });

    it("is ambiguous for a typed item when the product has no type", () => {
      expect(matchProductToItem("pork shoulder", { itemKey: "pork shoulder roast", productTypeKey: null })).toBe(
        "ambiguous",
      );
      // The user's own type for an item counts as its type.
      expect(matchProductToItem("example cut", { itemKey: "example cut roast", productTypeKey: null }, "beef")).toBe(
        "ambiguous",
      );
    });

    it("stays null where the words or the types decide it", () => {
      // Types that disagree.
      expect(matchProductToItem("tomato", { itemKey: "tomato sauce", productTypeKey: "canned" })).toBeNull();
      // A produce item the product's item doesn't end with: where the words sit decides, typed or not.
      expect(matchProductToItem("grape", { itemKey: "grape tomato", productTypeKey: null })).toBeNull();
      // The words aren't there, or a distinct item holds them.
      expect(matchProductToItem("pork chop", { itemKey: "pork shoulder roast", productTypeKey: null })).toBeNull();
      expect(matchProductToItem("onion", { itemKey: "green onion relish", productTypeKey: null })).toBeNull();
    });

    it("leaves exact and close as they were", () => {
      expect(matchProductToItem("pork shoulder", { itemKey: "pork shoulder", productTypeKey: null })).toBe("exact");
      expect(matchProductToItem("pork", { itemKey: "pork shoulder", productTypeKey: "pork" })).toBe("close");
    });
  });
});

describe("detectDeal", () => {
  const price = (overrides: Partial<KrogerPrice>): KrogerPrice => ({
    regular: 4.29,
    promo: 3.49,
    effectiveAt: inDays(-3),
    expiresAt: inDays(4),
    ...overrides,
  });
  const detect = (overrides: Partial<KrogerPrice>, timezone = NEW_YORK) =>
    detectDeal(price(overrides), { now: NOW, timezone });

  it("finds a promo below the regular price, with its share off and last day", () => {
    expect(detect({})).toEqual({
      discount: 80 / 429,
      expiresAt: inDays(4),
      endsDay: "2026-12-06",
      noStatedEnd: false,
    });
  });

  it("needs a promo below a positive regular price", () => {
    expect(detectDeal(null, { now: NOW, timezone: NEW_YORK })).toBeNull();
    expect(detect({ promo: null })).toBeNull();
    expect(detect({ promo: 4.29 })).toBeNull();
    expect(detect({ promo: 4.99 })).toBeNull();
  });

  it("needs at least 10% off", () => {
    expect(detect({ regular: 3, promo: 2.7 })?.discount).toBeCloseTo(0.1);
    expect(detect({ regular: 3, promo: 2.71 })).toBeNull();
  });

  it("needs at least $0.25 off, counted in cents", () => {
    expect(detect({ regular: 2.5, promo: 2.25 })).not.toBeNull();
    expect(detect({ regular: 2, promo: 1.76 })).toBeNull();
    // 0.3 − 0.05 is 0.24999… in floating point; in cents it's 25.
    expect(detect({ regular: 0.3, promo: 0.05 })).not.toBeNull();
  });

  it("drops a promo that has ended, and keeps one ending this instant", () => {
    expect(detect({ expiresAt: new Date(NOW.getTime() - 1).toISOString() })).toBeNull();
    expect(detect({ expiresAt: NOW.toISOString() })).not.toBeNull();
  });

  it("gives an expiry that doesn't parse no stated end, rather than throwing", () => {
    expect(detect({ expiresAt: "not a date" })).toEqual({
      discount: 80 / 429,
      expiresAt: null,
      endsDay: null,
      noStatedEnd: true,
    });
  });

  it("gives a far-future end, or none, no stated end and no day", () => {
    expect(detect({ expiresAt: inDays(NO_STATED_END_DAYS + 1) })).toMatchObject({ noStatedEnd: true, endsDay: null });
    expect(detect({ expiresAt: "2099-12-11T04:59:59.999Z" })).toMatchObject({ noStatedEnd: true, endsDay: null });
    expect(detect({ expiresAt: null })).toEqual({
      discount: 80 / 429,
      expiresAt: null,
      endsDay: null,
      noStatedEnd: true,
    });
    expect(detect({ expiresAt: inDays(NO_STATED_END_DAYS) })).toMatchObject({ noStatedEnd: false });
  });

  it("takes the last day in the store's time zone", () => {
    // 23:59:59.999 in New York is 04:59:59.999Z the next day.
    expect(detect({ expiresAt: "2026-12-05T04:59:59.999Z" })?.endsDay).toBe("2026-12-04");
    const lateUtc = { expiresAt: "2026-12-02T07:59:59.000Z" };
    const early = new Date("2026-12-01T12:00:00.000Z");
    expect(detectDeal(price(lateUtc), { now: early, timezone: "America/Los_Angeles" })?.endsDay).toBe("2026-12-01");
    expect(detectDeal(price(lateUtc), { now: early, timezone: NEW_YORK })?.endsDay).toBe("2026-12-02");
  });
});

describe("ingredientCounts", () => {
  it("counts produce, proteins and pasta, not dairy, eggs, pantry goods, bread, rice or tortillas", () => {
    for (const type of DEAL_INGREDIENT_TYPES) expect(ingredientCounts({ bulk: false }, type), type).toBe(true);
    expect(DEAL_INGREDIENT_TYPES).toEqual(["produce", "chicken", "beef", "pork", "turkey", "seafood", "tofu", "pasta"]);
    for (const type of ["milk", "cheese", "yogurt", "butter", "cream", "egg", "spice", "oil", "flour", "sauce"]) {
      expect(ingredientCounts({ bulk: false }, type), type).toBe(false);
    }
    for (const type of ["canned", "bread", "rice", "tortilla", "Example type"]) {
      expect(ingredientCounts({ bulk: false }, type), type).toBe(false);
    }
  });

  it("never counts a bulk ingredient, and leaves an untyped one unknown", () => {
    expect(ingredientCounts({ bulk: true }, "produce")).toBe(false);
    expect(ingredientCounts({ bulk: true }, null)).toBe(false);
    expect(ingredientCounts({ bulk: false }, null)).toBe("unknown");
  });
});

describe("searchTermFor", () => {
  it("takes a clean item key of 3–127 characters", () => {
    expect(searchTermFor("onion")).toBe("onion");
    expect(searchTermFor("chicken thigh")).toBe("chicken thigh");
    expect(searchTermFor("ox")).toBeNull();
    expect(searchTermFor("a".repeat(128))).toBeNull();
    expect(searchTermFor("a".repeat(127))).toBe("a".repeat(127));
    // Not a key normalizeItem would write: a line that names no item.
    expect(searchTermFor("2 lbs")).toBeNull();
    expect(searchTermFor("Onions")).toBeNull();
  });
});

type Ingredient = { id: string; name: string; bulk: boolean };
const ingredient = (id: string, name: string, bulk = false): Ingredient => ({ id, name, bulk });

describe("selectRecipeTerms", () => {
  it("searches the main ingredients, the ones in the most recipes first", () => {
    const recipes = [
      { id: "r1", ingredients: [ingredient("a", "2 lbs chicken thighs"), ingredient("b", "1 onion, diced")] },
      { id: "r2", ingredients: [ingredient("c", "Onions"), ingredient("d", "8 oz penne")] },
      {
        id: "r3",
        ingredients: [ingredient("e", "1 red onion"), ingredient("f", "onion"), ingredient("g", "Chicken thighs")],
      },
    ];
    const { terms, ingredientItems } = selectRecipeTerms({ recipes, settings: [] });

    expect(terms).toEqual(["onion", "chicken thigh", "penne", "red onion"]);
    expect(Object.fromEntries(ingredientItems)).toEqual({
      a: "chicken thigh",
      b: "onion",
      c: "onion",
      d: "penne",
      e: "red onion",
      f: "onion",
      g: "chicken thigh",
    });
  });

  it("leaves out bulk, dairy, eggs and pantry goods, and keeps an untyped ingredient", () => {
    const recipes = [
      {
        id: "r1",
        ingredients: [
          ingredient("a", "1 cup shredded cheddar cheese"),
          ingredient("b", "2 eggs"),
          ingredient("c", "2 tbsp olive oil"),
          ingredient("d", "1 tsp salt"),
          ingredient("e", "Yellow onion", true),
          ingredient("f", "Example root"),
          ingredient("g", "1 cup milk"),
          ingredient("h", "2 tortillas"),
        ],
      },
    ];
    const { terms, ingredientItems } = selectRecipeTerms({ recipes, settings: [] });

    expect(terms).toEqual(["example root"]);
    expect([...ingredientItems.keys()]).toEqual(["f"]);
  });

  it("follows merges, once, and keeps the item it ends at", () => {
    const settings: ItemSettingLike[] = [{ itemKey: "red onion", mergeInto: "onion" }];
    const recipes = [{ id: "r1", ingredients: [ingredient("a", "1 red onion"), ingredient("b", "onion")] }];
    const { terms, ingredientItems } = selectRecipeTerms({ recipes, settings });

    expect(terms).toEqual(["onion"]);
    expect(Object.fromEntries(ingredientItems)).toEqual({ a: "onion", b: "onion" });
  });

  it("leaves out items bought at another store, merged or not", () => {
    const settings: ItemSettingLike[] = [
      { itemKey: "salmon", store: "Example Fish Market" },
      { itemKey: "salmon fillet", mergeInto: "salmon" },
    ];
    const recipes = [
      {
        id: "r1",
        ingredients: [ingredient("a", "Salmon"), ingredient("b", "2 salmon fillets"), ingredient("c", "Lime")],
      },
    ];
    const { terms, ingredientItems } = selectRecipeTerms({ recipes, settings });

    expect(terms).toEqual(["lime"]);
    expect([...ingredientItems.keys()]).toEqual(["c"]);
  });

  it("uses the user's type for an item", () => {
    const settings: ItemSettingLike[] = [
      { itemKey: "example root", productTypeKey: "produce" },
      { itemKey: "example cheese", productTypeKey: "cheese" },
    ];
    const recipes = [{ id: "r1", ingredients: [ingredient("a", "Example root"), ingredient("b", "Example cheese")] }];
    expect(selectRecipeTerms({ recipes, settings }).terms).toEqual(["example root"]);
  });

  it("drops lines that name no item and terms Kroger wouldn't take, keeping the ingredient", () => {
    const recipes = [
      { id: "r1", ingredients: [ingredient("a", "2 lbs"), ingredient("b", "Ox"), ingredient("c", "Kale")] },
    ];
    const { terms, ingredientItems } = selectRecipeTerms({ recipes, settings: [] });

    expect(terms).toEqual(["kale"]);
    // "ox" can't be searched, but it's still one of the recipe's main ingredients.
    expect(Object.fromEntries(ingredientItems)).toEqual({ b: "ox", c: "kale" });
  });

  it("counts a recipe once per item, and caps the terms", () => {
    const many = Array.from({ length: RECIPE_TERMS_MAX + 5 }, (_, i) => ingredient(`x${i}`, `Example root ${i}x`));
    const recipes = [
      { id: "r1", ingredients: [...many, ingredient("k1", "Kale"), ingredient("k2", "kale")] },
      { id: "r2", ingredients: [ingredient("k3", "Kale")] },
    ];
    const { terms, ingredientItems } = selectRecipeTerms({ recipes, settings: [] });

    expect(terms).toHaveLength(RECIPE_TERMS_MAX);
    expect(terms[0]).toBe("kale");
    // Past the cap, an ingredient still has its item; it just has no deals.
    expect(ingredientItems.size).toBe(RECIPE_TERMS_MAX + 5 + 3);
  });
});

describe("ingredientDeals", () => {
  function run(
    products: KrogerProduct[],
    terms: string[],
    options: Partial<Parameters<typeof ingredientDeals>[0]> = {},
  ): Map<string, ItemDeal[]> {
    return ingredientDeals({
      products: products.map(toDealProduct),
      terms,
      purchaseItems: [],
      settings: [],
      profile: emptyProfile(),
      now: NOW,
      timezone: NEW_YORK,
      ...options,
    });
  }
  const ids = (deals: ItemDeal[] | undefined) => deals?.map(({ deal }) => deal.productId);

  it("counts a product for every item it matches, once in each", () => {
    const redOnion = product({ description: "Red Onions", categories: [PRODUCE] });
    const deals = run([redOnion, redOnion], ["red onion", "onion"]);

    expect(ids(deals.get("red onion"))).toEqual([redOnion.productId]);
    expect(ids(deals.get("onion"))).toEqual([redOnion.productId]);
    expect(deals.get("red onion")?.[0].match).toBe("exact");
    expect(deals.get("onion")?.[0].match).toBe("close");
  });

  it("puts exact matches before close ones, then the bigger discount first", () => {
    const yellow = product({ description: "Yellow Onions", categories: [PRODUCE], price: priceOff(2) });
    const plain = product({ description: "Onions", categories: [PRODUCE], price: priceOff(0.5) });
    const red = product({ description: "Red Onions", categories: [PRODUCE], price: priceOff(1) });

    expect(ids(run([yellow, red, plain], ["onion"]).get("onion"))).toEqual([
      plain.productId,
      yellow.productId,
      red.productId,
    ]);
  });

  it("answers only items with a deal, and only deals that are on now", () => {
    const expired = product({
      description: "Kale",
      categories: [PRODUCE],
      price: { regular: 3, promo: 2, effectiveAt: null, expiresAt: inDays(-1) },
    });
    const regular = product({
      description: "Lime",
      categories: [PRODUCE],
      price: { regular: 1, promo: null, effectiveAt: null, expiresAt: null },
    });
    const unpriced = product({ description: "Lemon", categories: [PRODUCE], price: null });

    expect(run([expired, regular, unpriced], ["kale", "lime", "lemon"]).size).toBe(0);
  });

  it("never counts cheese, eggs or olive oil, even when an untyped ingredient matches them", () => {
    const cheese = product({ description: "Shredded Cheddar Cheese" });
    const eggs = product({ description: "Large Eggs 12 ct" });
    const oil = product({ description: "Extra Virgin Olive Oil" });
    expect(run([cheese, eggs, oil], ["cheddar cheese", "egg", "olive oil"]).size).toBe(0);

    // An unknown item ("example queso") matched by a product that is cheese.
    const queso: DealProduct = {
      ...toDealProduct(product({ description: "Example Queso" })),
      productTypeKey: "cheese",
    };
    expect(ingredientDeals({ ...baseInput(), products: [queso], terms: ["queso"] }).size).toBe(0);
  });

  it("leaves out an avoided brand or tag, and products missing a required tag", () => {
    const glutenFree = product({
      description: "Gluten Free Penne Pasta",
      labels: { organicClaim: null, nonGmoClaim: null, declarations: declarationsFor("glutenFree"), allergens: [] },
    });
    const plain = product({ description: "Penne Pasta" });
    const avoidedBrand = product({ description: "Example Mills Penne Pasta", brand: "Example Mills" });

    const rules = profileWith({ productTypeKey: "pasta", require: ["glutenFree"] });
    expect(ids(run([plain, glutenFree], ["penne pasta"], { profile: rules }).get("penne pasta"))).toEqual([
      glutenFree.productId,
    ]);

    const avoid = profileWith({ productTypeKey: "pasta", avoidBrands: ["example mills"], avoidTags: ["glutenFree"] });
    expect(ids(run([plain, glutenFree, avoidedBrand], ["penne pasta"], { profile: avoid }).get("penne pasta"))).toEqual(
      [plain.productId],
    );

    // The all-products rule applies too.
    const all = profileWith({ productTypeKey: "*", avoidBrands: ["Example Mills"] });
    expect(ids(run([avoidedBrand], ["penne pasta"], { profile: all }).get("penne pasta"))).toBeUndefined();
  });

  it("reads a brand named only in the description for avoided and preferred brands", () => {
    const thighs = product({ description: "Example Farms® Chicken Thighs", brand: null, price: priceOff(1) });
    const other = product({ description: "Chicken Thighs", price: priceOff(2) });

    const avoid = profileWith({ productTypeKey: "chicken", avoidBrands: ["Example Farms"] });
    expect(ids(run([thighs, other], ["chicken thigh"], { profile: avoid }).get("chicken thigh"))).toEqual([
      other.productId,
    ]);

    const prefer = profileWith({ productTypeKey: "chicken", preferBrands: ["example farms"] });
    const deals = run([thighs, other], ["chicken thigh"], { profile: prefer }).get("chicken thigh");
    expect(ids(deals)).toEqual([thighs.productId, other.productId]);
    expect(deals?.[0].deal.notes).toContain("A brand you prefer");
    // What's shown is still Kroger's field, unchanged.
    expect(deals?.[0].deal.brand).toBeNull();
  });

  it("puts the user's usual first, then what a rule prefers", () => {
    const bigSale = product({ description: "Chicken Thighs", price: priceOff(2) });
    const organic = product({
      description: "Organic Chicken Thighs",
      price: priceOff(1),
      labels: { organicClaim: KROGER_ORGANIC_CLAIMS[0], nonGmoClaim: null, declarations: [], allergens: [] },
    });
    const usual = product({
      description: "Example Farms Chicken Thighs",
      brand: "Example Farms",
      price: priceOff(0.5),
    });

    const purchaseItems = [
      { itemKey: "chicken thigh", products: [{ upc: usual.upc.replace(/^0+/, "") }, { upc: null }] },
    ];
    const profile = profileWith({ productTypeKey: "chicken", preferTags: ["organic"] });
    const deals = run([bigSale, organic, usual], ["chicken thigh"], { purchaseItems, profile }).get("chicken thigh");

    expect(ids(deals)).toEqual([usual.productId, organic.productId, bigSale.productId]);
    expect(deals?.[0].deal).toMatchObject({ usual: true, notes: ["Your usual"] });
    expect(deals?.[1].deal).toMatchObject({ usual: false, notes: ["Labeled organic, which you prefer"] });
    expect(deals?.[2].deal.notes).toEqual([]);
  });

  it("knows the usual by a receipt's UPC-A, check digit and all, as the cart does", () => {
    const usual = product({ description: "Example Farms Chicken Thighs", upc: "0001234567890" });
    const purchaseItems = [{ itemKey: "chicken thigh", products: [{ upc: "012345678905" }] }];
    const deals = run([usual], ["chicken thigh"], { purchaseItems }).get("chicken thigh");
    expect(deals?.[0].deal).toMatchObject({ usual: true, notes: ["Your usual"] });
  });

  it("puts a preferred brand ahead of a bigger sale, and the organic onion first for 'prefers organic produce'", () => {
    const plain = product({ description: "Yellow Onions", categories: [PRODUCE], price: priceOff(2) });
    const organic = product({
      description: "Organic Yellow Onions",
      categories: [PRODUCE],
      price: priceOff(1),
      labels: { organicClaim: KROGER_ORGANIC_CLAIMS[0], nonGmoClaim: null, declarations: [], allergens: [] },
    });
    const profile = profileWith({ productTypeKey: "produce", preferTags: ["organic"] });
    expect(ids(run([plain, organic], ["yellow onion"], { profile }).get("yellow onion"))).toEqual([
      organic.productId,
      plain.productId,
    ]);

    const branded = product({
      description: "Example Farms Yellow Onions",
      brand: "Example Farms",
      price: priceOff(0.5),
    });
    const brands = profileWith({ productTypeKey: "produce", preferBrands: ["Example Farms"] });
    const deals = run([plain, branded], ["yellow onion"], { profile: brands }).get("yellow onion");
    expect(ids(deals)).toEqual([branded.productId, plain.productId]);
    expect(deals?.[0].deal.notes).toEqual(["A brand you prefer"]);
  });

  it("sends Kroger's strings and prices unchanged, with our labels beside them", () => {
    const kale = product({
      description: "Example® Lacinato KALE — 1 Bunch ",
      brand: "Example",
      size: "1 bunch",
      soldBy: "UNIT",
      categories: [PRODUCE],
      stockLevel: KROGER_STOCK_LEVELS.low,
      price: { regular: 3.29, promo: 2.5, effectiveAt: null, expiresAt: "2026-12-09T04:59:59.999Z" },
      labels: { organicClaim: null, nonGmoClaim: null, declarations: declarationsFor("vegan"), allergens: [] },
    });
    const [only] = run([kale], ["kale"]).get("kale")!;

    expect(only.deal).toEqual({
      productId: kale.productId,
      brand: "Example",
      description: "Example® Lacinato KALE — 1 Bunch ",
      size: "1 bunch",
      soldBy: "UNIT",
      promoPrice: 2.5,
      regularPrice: 3.29,
      endsDay: "2026-12-08",
      tags: ["vegan"],
      notes: ["Labeled vegan", "Low stock"],
      usual: false,
      stockLevel: KROGER_STOCK_LEVELS.low,
    });
    expect(Object.keys(only.deal)).not.toContain("discount");
  });

  it("ignores a product that's out of stock, so it marks nothing", () => {
    const out = product({ description: "Kale", categories: [PRODUCE], stockLevel: KROGER_STOCK_LEVELS.out });
    const inStock = product({ description: "Lacinato Kale", categories: [PRODUCE], price: priceOff(0.5) });
    expect(run([out], ["kale"]).size).toBe(0);
    expect(ids(run([out, inStock], ["kale"]).get("kale"))).toEqual([inStock.productId]);
  });

  it("leaves the regular price out when savings aren't shown", () => {
    expect(SHOW_SAVINGS).toBe(true);
    const kale = product({ description: "Kale", categories: [PRODUCE] });
    expect(run([kale], ["kale"], { showSavings: false }).get("kale")?.[0].deal.regularPrice).toBeNull();
  });

  it("types an item by the user's setting", () => {
    const ramp = product({ description: "Wild Ramps", categories: [PRODUCE] });
    expect(run([ramp], ["ramp"]).get("ramp")).toHaveLength(1);
    expect(run([ramp], ["ramp"], { settings: [{ itemKey: "ramp", productTypeKey: "spice" }] }).size).toBe(0);
  });

  it("gives an untyped product named as the item the item's type, so the user's setting brings its deals back", () => {
    const shank = product({ description: "Example Lamb Shank", brand: "Example", categories: ["Example Aisle"] });
    expect(toDealProduct(shank).productTypeKey).toBeNull();
    expect(run([shank], ["lamb shank"]).size).toBe(0);

    const settings = [{ itemKey: "lamb shank", productTypeKey: "beef" }];
    expect(ids(run([shank], ["lamb shank"], { settings }).get("lamb shank"))).toEqual([shank.productId]);
    // Only an exact match takes the item's type: a longer untyped name stays unknown.
    const rub = product({
      description: "Example Lamb Shank Rub",
      brand: "Example",
      categories: ["Example Aisle"],
    });
    expect(run([rub], ["lamb shank"], { settings }).size).toBe(0);
    // And a setting to a type that doesn't count leaves it out.
    expect(run([shank], ["lamb shank"], { settings: [{ itemKey: "lamb shank", productTypeKey: "spice" }] }).size).toBe(
      0,
    );
  });
  describe("an ambiguous match (Phase 6 T10)", () => {
    // "Pork shoulder roast" has no type; "pork shoulder" is pork.
    const roast = () => product({ description: "Example Farms Pork Shoulder Roast", brand: "Example Farms" });
    const soup = () => product({ description: "Example Farms Chicken Noodle Soup", brand: "Example Farms" });

    it("doesn't count without a verdict, as in Phase 5", () => {
      expect(run([roast()], ["pork shoulder", "pork"]).size).toBe(0);
    });

    it("counts as close, with the item's type, when the model says the product is the item", () => {
      const pork = roast();
      const deals = run([pork, soup()], ["pork shoulder", "pork", "chicken"], {
        sameItem: (itemKey, productId) => itemKey === "pork shoulder" && productId === pork.productId,
      });
      expect([...deals.keys()]).toEqual(["pork shoulder"]);
      expect(deals.get("pork shoulder")).toEqual([expect.objectContaining({ match: "close" })]);
      expect(deals.get("pork shoulder")?.[0].deal).toMatchObject({ productId: pork.productId, promoPrice: 3.49 });
    });

    it("never counts what a verdict can't change: a pair the model says isn't the item, or a product that fails another check", () => {
      const pork = roast();
      expect(run([pork], ["pork shoulder"], { sameItem: () => false }).size).toBe(0);
      const regular = product({
        description: "Example Farms Pork Shoulder Roast",
        brand: "Example Farms",
        price: { regular: 5, promo: null, effectiveAt: null, expiresAt: null },
      });
      const out = product({
        description: "Example Farms Pork Shoulder Roast",
        brand: "Example Farms",
        stockLevel: KROGER_STOCK_LEVELS.out,
      });
      expect(run([regular, out], ["pork shoulder"], { sameItem: () => true }).size).toBe(0);
    });

    it("ranks a confirmed product as a close match: after an exact one", () => {
      const pork = roast();
      const exact = product({
        description: "Example Farms Pork Shoulder",
        brand: "Example Farms",
        price: priceOff(0.5),
      });
      const deals = run([pork, exact], ["pork shoulder"], { sameItem: () => true });
      expect(ids(deals.get("pork shoulder"))).toEqual([exact.productId, pork.productId]);
    });
  });

  describe("ambiguousPairs", () => {
    const pairs = (
      products: KrogerProduct[],
      terms: string[],
      options: Partial<Parameters<typeof ambiguousPairs>[0]> = {},
    ) =>
      ambiguousPairs({ ...baseInput(), products: products.map(toDealProduct), terms, ...options }).map(
        ({ itemKey, product: found }) => [itemKey, found.productId],
      );

    it("lists each ambiguous pair once, in the terms' order, and no exact or close match", () => {
      const roast = product({ description: "Example Farms Pork Shoulder Roast", brand: "Example Farms" });
      const chops = product({ description: "Example Farms Pork Chops", brand: "Example Farms" });
      expect(pairs([roast, chops, roast], ["pork", "pork shoulder", "pork"])).toEqual([
        ["pork", roast.productId],
        ["pork shoulder", roast.productId],
      ]);
    });

    it("leaves out a pair that couldn't count whatever the model said", () => {
      const regular = product({
        description: "Example Farms Pork Shoulder Roast",
        brand: "Example Farms",
        price: { regular: 5, promo: null, effectiveAt: null, expiresAt: null },
      });
      const out = product({
        description: "Example Farms Pork Shoulder Roast",
        brand: "Example Farms",
        stockLevel: KROGER_STOCK_LEVELS.out,
      });
      const avoided = product({ description: "Testwood Pork Shoulder Roast", brand: "Testwood" });
      // An untyped item and an untyped product: nothing makes it a main ingredient.
      const pesto = product({ description: "Example Farms Ramp Pesto", brand: "Example Farms" });
      expect(
        pairs([regular, out, avoided, pesto], ["pork shoulder", "ramp"], {
          profile: profileWith({ productTypeKey: "pork", avoidBrands: ["Testwood"] }),
        }),
      ).toEqual([]);
    });
  });
});

function priceOff(dollars: number): KrogerPrice {
  return { regular: 5, promo: 5 - dollars, effectiveAt: null, expiresAt: inDays(3) };
}

function baseInput(): Parameters<typeof ingredientDeals>[0] {
  return {
    products: [],
    terms: [],
    purchaseItems: [],
    settings: [],
    profile: emptyProfile(),
    now: NOW,
    timezone: NEW_YORK,
  };
}

describe("rankRecipesOnSale", () => {
  const recipe = (id: string, name: string, ingredientIds: string[]) => ({
    id,
    name,
    updatedAt: "2026-11-30T10:00:00.000Z",
    ingredients: ingredientIds.map((ingredientId) => ingredient(ingredientId, ingredientId)),
  });
  const onSale = (...discounts: number[]) => discounts.map((discount) => ({ discount }));

  it("ranks by the number on sale, then the share, then the best discount, then the name", () => {
    const recipes = [
      recipe("onion-only", "Onion tart", ["o1"]),
      recipe("thighs-and-onion", "Chicken and onions", ["c2", "o2", "x2"]),
      recipe("half", "Half on sale", ["o3", "x3"]),
      recipe("big", "Big discount", ["k4"]),
      recipe("b-name", "Beet salad", ["l5"]),
      recipe("a-name", "Apple slaw", ["l6"]),
      recipe("none", "Nothing on sale", ["x7"]),
    ];
    const ingredientItems = new Map([
      ["o1", "onion"],
      ["c2", "chicken thigh"],
      ["o2", "onion"],
      ["x2", "example root"],
      ["o3", "onion"],
      ["x3", "example root"],
      ["k4", "kale"],
      ["l5", "lime"],
      ["l6", "lime"],
      ["x7", "example root"],
    ]);
    const dealsByItem = new Map([
      ["onion", onSale(0.2, 0.1)],
      ["chicken thigh", onSale(0.15)],
      ["kale", onSale(0.4)],
      ["lime", onSale(0.2)],
    ]);

    const ranked = rankRecipesOnSale({ recipes, ingredientItems, dealsByItem });

    expect(ranked.map((entry) => entry.recipeId)).toEqual([
      "thighs-and-onion",
      "big",
      "a-name",
      "b-name",
      "onion-only",
      "half",
    ]);
    expect(ranked[0]).toEqual({
      recipeId: "thighs-and-onion",
      updatedAt: "2026-11-30T10:00:00.000Z",
      onSale: [
        { ingredientId: "c2", itemKey: "chicken thigh" },
        { ingredientId: "o2", itemKey: "onion" },
      ],
      onSaleCount: 2,
      mainCount: 3,
    });
    expect(GOOD_THIS_WEEK_MAX).toBe(4);
  });

  it("marks an ingredient merged into another item by that item's deal", () => {
    const recipes = [recipe("r1", "Salsa", ["red"])];
    const ranked = rankRecipesOnSale({
      recipes,
      ingredientItems: new Map([["red", "onion"]]),
      dealsByItem: new Map([["onion", onSale(0.2)]]),
    });
    expect(ranked).toEqual([
      {
        recipeId: "r1",
        updatedAt: recipes[0].updatedAt,
        onSale: [{ ingredientId: "red", itemKey: "onion" }],
        onSaleCount: 1,
        mainCount: 1,
      },
    ]);
  });

  it("counts an item a recipe lists twice once, and still marks both lines", () => {
    const recipes = [
      recipe("onion-twice", "Onion twice", ["o1", "o2"]),
      recipe("onion-and-thigh", "Thighs and onion", ["o3", "c3"]),
    ];
    const ranked = rankRecipesOnSale({
      recipes,
      ingredientItems: new Map([
        ["o1", "onion"],
        ["o2", "onion"],
        ["o3", "onion"],
        ["c3", "chicken thigh"],
      ]),
      dealsByItem: new Map([
        ["onion", onSale(0.2)],
        ["chicken thigh", onSale(0.1)],
      ]),
    });
    expect(ranked.map((entry) => entry.recipeId)).toEqual(["onion-and-thigh", "onion-twice"]);
    expect(ranked[1]).toMatchObject({
      onSale: [
        { ingredientId: "o1", itemKey: "onion" },
        { ingredientId: "o2", itemKey: "onion" },
      ],
      onSaleCount: 1,
      mainCount: 1,
    });
  });

  it("leaves out recipes with nothing on sale, and ingredients that don't count", () => {
    const recipes = [recipe("r1", "Soup", ["a", "b"])];
    expect(rankRecipesOnSale({ recipes, ingredientItems: new Map([["a", "kale"]]), dealsByItem: new Map() })).toEqual(
      [],
    );
    expect(
      rankRecipesOnSale({
        recipes,
        ingredientItems: new Map([["a", "kale"]]),
        dealsByItem: new Map([["kale", onSale(0.2)]]),
      })[0].mainCount,
    ).toBe(1);
  });
});

describe("the end to end path, from recipes to ranked marks", () => {
  it("ranks a chicken-thigh-and-onion recipe above an onion one, and never marks cheese, eggs or oil", () => {
    const recipes = [
      {
        id: "r1",
        name: "Chicken thighs with onions",
        updatedAt: "2026-11-30T10:00:00.000Z",
        ingredients: [
          ingredient("a", "2 lbs chicken thighs"),
          ingredient("b", "1 yellow onion"),
          ingredient("c", "Salt"),
        ],
      },
      {
        id: "r2",
        name: "Onion soup",
        updatedAt: "2026-11-29T10:00:00.000Z",
        ingredients: [ingredient("d", "3 onions"), ingredient("e", "Gruyere cheese")],
      },
      {
        id: "r3",
        name: "Frittata",
        updatedAt: "2026-11-28T10:00:00.000Z",
        ingredients: [ingredient("f", "6 eggs"), ingredient("g", "Cheddar cheese"), ingredient("h", "Olive oil")],
      },
    ];
    const { terms, ingredientItems } = selectRecipeTerms({ recipes, settings: [] });
    const products = [
      product({ description: "Chicken Thighs" }),
      product({ description: "Yellow Onions", categories: [PRODUCE] }),
      product({ description: "Large Eggs" }),
      product({ description: "Cheddar Cheese" }),
      product({ description: "Olive Oil" }),
    ].map(toDealProduct);
    const dealsByItem = ingredientDeals({ ...baseInput(), products, terms });
    const ranked = rankRecipesOnSale({ recipes, ingredientItems, dealsByItem });

    expect(ranked.map((entry) => [entry.recipeId, entry.onSale.map((sale) => sale.itemKey), entry.mainCount])).toEqual([
      ["r1", ["chicken thigh", "yellow onion"], 2],
      ["r2", ["onion"], 1],
    ]);

    const response = recipeDealsResponseSchema.parse({
      store: { name: "Example Market" },
      checkedAt: NOW.toISOString(),
      partial: false,
      termsChecked: terms.length,
      termsSkipped: 0,
      showSavings: SHOW_SAVINGS,
      recipes: ranked,
      deals: Object.fromEntries([...dealsByItem].map(([itemKey, deals]) => [itemKey, deals.map(({ deal }) => deal)])),
    });
    expect(Object.keys(response.deals).sort()).toEqual(["chicken thigh", "onion", "yellow onion"]);
  });
});
