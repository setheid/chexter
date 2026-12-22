import { describe, expect, it } from "vitest";

import {
  CART_CANDIDATES_MAX,
  estimatedTotal,
  isChoosable,
  isSendable,
  lineFromPick,
  pickLine,
  productLineKey,
  repickLine,
  reviewGroup,
  wouldSend,
  type LineBasis,
  type PickLineInput,
  type RatingLike,
} from "../src/cart-picking";
import type { CartLine } from "../src/cart-runs";
import { toDealProduct, type DealProduct } from "../src/deals";
import type { KrogerProduct } from "../src/kroger";
import { KROGER_CATEGORY_TYPES, KROGER_STOCK_LEVELS } from "../src/kroger-vocabulary";
import { CART_PACKAGE_COUNT_MAX, needAmount } from "../src/package-math";
import { effectiveRule, emptyProfile, type EffectiveRule, type ProductTag } from "../src/profile";

// Every title and brand is invented, in Kroger's style.
const NOW = new Date("2026-12-16T12:00:00.000Z");
const DAY = 86_400_000;
const inDays = (days: number) => new Date(NOW.getTime() + days * DAY).toISOString();
const PRODUCE = Object.entries(KROGER_CATEGORY_TYPES).find(([, type]) => type === "produce")![0];

let nextUpc = 1000;

type ProductInput = {
  description: string;
  brand?: string | null;
  upc?: string;
  size?: string | null;
  soldBy?: string;
  regular?: number | null;
  promo?: number | null;
  expiresAt?: string | null;
  stockLevel?: string | null;
  curbside?: boolean;
  tags?: ProductTag[];
  produce?: boolean;
};

function product(input: ProductInput): DealProduct {
  const upc = input.upc ?? String(nextUpc++).padStart(13, "0");
  const raw: KrogerProduct = {
    productId: upc,
    upc,
    brand: input.brand === undefined ? null : input.brand,
    description: input.description,
    categories: input.produce ? [PRODUCE] : [],
    size: input.size === undefined ? "1 gal" : input.size,
    soldBy: input.soldBy ?? "UNIT",
    price:
      input.regular === null
        ? null
        : {
            regular: input.regular ?? 3.99,
            promo: input.promo ?? null,
            effectiveAt: null,
            expiresAt: input.expiresAt === undefined ? null : input.expiresAt,
          },
    stockLevel: input.stockLevel ?? null,
    fulfillment: { curbside: input.curbside ?? true, delivery: true, inStore: true, shipToHome: false },
    labels: { organicClaim: null, nonGmoClaim: null, declarations: [], allergens: [] },
  };
  return { ...toDealProduct(raw), tags: input.tags ?? [] };
}

const milk = (brand: string, regular: number, extra: Partial<ProductInput> = {}) =>
  product({ description: `${brand}® 2% Reduced Fat Milk`, brand, regular, ...extra });

function rated(
  item: Pick<DealProduct, "upc" | "brand" | "description">,
  status: RatingLike["status"],
  updatedAt = inDays(-1),
): RatingLike {
  return { upc: item.upc, brand: item.brand, description: item.description, status, updatedAt };
}

function ruleFor(type: string | null, overrides: Partial<EffectiveRule> = {}): EffectiveRule {
  return { ...effectiveRule(emptyProfile(), type), ...overrides };
}

function input(overrides: Partial<PickLineInput> = {}): PickLineInput {
  return {
    itemKey: "milk",
    itemTypeKey: "milk",
    need: needAmount({ numeric: 1, unit: "gal" }),
    ratings: [],
    history: [],
    rule: ruleFor("milk"),
    now: NOW,
    products: [],
    sameItem: () => false,
    timezone: "America/New_York",
    ...overrides,
  };
}

const upcs = (candidates: readonly { upc: string }[]) => candidates.map((candidate) => candidate.upc);

describe("productLineKey", () => {
  const key = (description: string, brand: string | null = null) => productLineKey({ description, brand });

  it("gives one product in several sizes one key", () => {
    expect(key("Kroger® 2% Reduced Fat Milk", "Kroger")).toBe(key("Kroger® 2% Reduced Fat Milk Half Gallon", "Kroger"));
    expect(key("Kroger® 2% Reduced Fat Milk 1 gal", "Kroger")).toBe(
      key("Kroger® 2% Reduced Fat Milk 1/2 gal", "Kroger"),
    );
    expect(key("Example Farms® Large Grade A Eggs 12 ct", "Example Farms")).toBe(
      key("Example Farms® Large Grade A Eggs 18 Count", "Example Farms"),
    );
    expect(key("Example Farms® Large Grade A Eggs 1 Dozen", "Example Farms")).toBe(
      key("Example Farms® Large Grade A Eggs 18 Count", "Example Farms"),
    );
    expect(key("Example Farms® Large Grade A Eggs Dozen", "Example Farms")).toBe(
      key("Example Farms® Large Grade A Eggs 18 Count", "Example Farms"),
    );
    expect(key("Testwood Orange Juice 52 fl. oz. Bottle", "Testwood")).toBe(
      key("Testwood Orange Juice 89 fl oz", "Testwood"),
    );
    expect(key("Sample Valley Chicken Breasts Family Pack", "Sample Valley")).toBe(
      key("Sample Valley Chicken Breasts", "Sample Valley"),
    );
  });

  it("keeps every word and number that makes a different product", () => {
    const pairs: [string, string][] = [
      ["Example Farms Ground Turkey 93/7", "Example Farms Ground Turkey 85/15"],
      ["Example Farms Boneless Skinless Chicken Thighs", "Example Farms Bone-In Chicken Thighs"],
      ["Example Farms 0% Greek Yogurt", "Example Farms 2% Greek Yogurt"],
      ["Example Farms Whole Milk", "Example Farms Chocolate Milk"],
      ["Example Farms 2% Reduced Fat Milk", "Example Farms 1% Lowfat Milk"],
      ["Example Farms Tomatoes", "Example Farms Tomatoes on the Vine"],
      ["Example Farms 5 Grain Bread", "Example Farms Bread"],
    ];
    for (const [a, b] of pairs) expect(key(a, "Example Farms"), `${a} / ${b}`).not.toBe(key(b, "Example Farms"));
  });

  it("tells brands apart, by `productBrand`, case aside", () => {
    expect(key("Kroger® 2% Reduced Fat Milk", "Kroger")).not.toBe(key("Testwood® 2% Reduced Fat Milk", "Testwood"));
    expect(key("Kroger® 2% Reduced Fat Milk", "Kroger")).toBe(key("Kroger® 2% Reduced Fat Milk", "KROGER"));
    expect(key("Kroger® 2% Reduced Fat Milk", null)).toBe(key("Kroger® 2% Reduced Fat Milk", "Kroger"));
  });
});

describe("pickLine: approved products", () => {
  it("picks the approved product that's cheapest per unit", () => {
    const dear = milk("Example Farms", 3.99);
    const cheap = milk("Sample Valley", 3.49);
    const result = pickLine(
      input({ products: [dear, cheap], ratings: [rated(dear, "approved"), rated(cheap, "approved")] }),
    );
    expect(result).toMatchObject({ status: "matched", reviewReason: null, defaultUpc: cheap.upc, pick: "approved" });
    expect(result.packageCount).toBe(1);
  });

  it("counts another size of an approved product as approved: two half gallons on sale beat the usual gallon", () => {
    const gallon = milk("Example Farms", 3.99);
    const half = milk("Example Farms", 2.49, { size: "1/2 gal", promo: 1.79, expiresAt: inDays(3) });
    const result = pickLine(input({ products: [gallon, half], ratings: [rated(gallon, "approved")] }));
    expect(result).toMatchObject({ defaultUpc: half.upc, pick: "approved", packageCount: 2 });
    expect(result.candidates.find((candidate) => candidate.upc === half.upc)).toMatchObject({
      approval: "sizeApproved",
      price: 1.79,
      lineCost: 3.58,
      packageCount: 2,
    });
  });

  it("doesn't count another product of the same brand as approved", () => {
    const twoPercent = milk("Example Farms", 3.99);
    const onePercent = product({ description: "Example Farms® 1% Lowfat Milk", brand: "Example Farms", regular: 3.89 });
    const result = pickLine(input({ products: [twoPercent, onePercent], ratings: [rated(twoPercent, "approved")] }));
    expect(result.defaultUpc).toBe(twoPercent.upc);
    expect(result.candidates.find((candidate) => candidate.upc === onePercent.upc)?.approval).toBeNull();
  });

  it("breaks a tie by the most bought, then fewer packages, then UPC", () => {
    const a = milk("Example Farms", 3.99, { upc: "0000000000001" });
    const b = milk("Sample Valley", 3.99, { upc: "0000000000002" });
    const ratings = [rated(a, "approved"), rated(b, "approved")];
    expect(pickLine(input({ products: [a, b], ratings })).defaultUpc).toBe(a.upc);
    const history = [{ upc: b.upc, brand: "Sample Valley", count: 5 }];
    expect(pickLine(input({ products: [a, b], ratings, history })).defaultUpc).toBe(b.upc);
  });

  it("lets an avoid rule beat an approval", () => {
    const avoided = milk("Testwood", 2.99);
    const other = milk("Example Farms", 3.99);
    const result = pickLine(
      input({
        products: [avoided, other],
        ratings: [rated(avoided, "approved")],
        rule: ruleFor("milk", { avoidBrands: ["testwood"] }),
      }),
    );
    expect(result).toMatchObject({ defaultUpc: other.upc, pick: "newForYou" });
    expect(result.candidates.find((candidate) => candidate.upc === avoided.upc)).toMatchObject({
      approval: "approved",
      avoided: true,
    });
  });

  it("lets an avoided tag beat an approval too", () => {
    const organic = milk("Example Farms", 4.99, { tags: ["organic"] });
    const result = pickLine(
      input({
        products: [organic],
        ratings: [rated(organic, "approved")],
        rule: ruleFor("milk", { avoidTags: ["organic"] }),
      }),
    );
    expect(result).toMatchObject({ defaultUpc: null, status: "needsReview", reviewReason: "onlyAvoided" });
  });
});

describe("pickLine: the cheaper option", () => {
  function offerFor(defaultPrice: number, cheaperPrice: number, gallons = 1) {
    const usual = milk("Example Farms", defaultPrice);
    const cheaper = milk("Sample Valley", cheaperPrice);
    const result = pickLine(
      input({
        products: [usual, cheaper],
        ratings: [rated(usual, "approved")],
        need: needAmount({ numeric: gallons, unit: "gal" }),
      }),
    );
    expect(result.defaultUpc).toBe(usual.upc);
    return { result, cheaper };
  }

  it("offers a cheaper unapproved product, and never picks it", () => {
    const { result, cheaper } = offerFor(4.0, 3.5);
    expect(result.offer).toEqual({ upc: cheaper.upc, savingPerLine: 0.5 });
    expect(result.status).toBe("matched");
  });

  it("needs at least $0.50 saved on the line", () => {
    expect(offerFor(4.0, 3.51).result.offer).toBeNull();
  });

  it("needs at least 10% off per unit", () => {
    expect(offerFor(5.0, 4.51, 4).result.offer).toBeNull();
    const { result, cheaper } = offerFor(5.0, 4.5, 4);
    expect(result.offer).toEqual({ upc: cheaper.upc, savingPerLine: 2 });
  });

  it("prices each with its own package count", () => {
    const usual = milk("Example Farms", 4.0);
    const halves = milk("Sample Valley", 1.75, { size: "1/2 gal" });
    const result = pickLine(input({ products: [usual, halves], ratings: [rated(usual, "approved")] }));
    expect(result.offer).toEqual({ upc: halves.upc, savingPerLine: 0.5 });
  });

  it("offers only the biggest saving", () => {
    const usual = milk("Example Farms", 4.0);
    const some = milk("Sample Valley", 3.4);
    const most = milk("Testwood", 3.0);
    const result = pickLine(input({ products: [usual, some, most], ratings: [rated(usual, "approved")] }));
    expect(result.offer).toEqual({ upc: most.upc, savingPerLine: 1 });
  });

  it("never offers a product whose size is in another family than the default's", () => {
    const eggs = product({ description: "Example Farms Large Eggs", brand: "Example Farms", size: "6 ct", regular: 3 });
    const bag = product({
      description: "Sample Valley Large Eggs",
      brand: "Sample Valley",
      size: "2 lb",
      regular: 1.99,
    });
    const result = pickLine(
      input({
        itemKey: "egg",
        itemTypeKey: "egg",
        need: null,
        products: [eggs, bag],
        ratings: [rated(eggs, "approved")],
      }),
    );
    expect(result).toMatchObject({ defaultUpc: eggs.upc, offer: null });
  });

  it("never offers a product whose units don't compare with the need, nor against a default whose units don't", () => {
    const need = needAmount({ numeric: 3, unit: "" });
    const bag = product({
      description: "Example Farms Lemons",
      brand: "Example Farms",
      size: "2 lb bag",
      regular: 3.99,
      produce: true,
    });
    const each = product({
      description: "Sample Valley Lemon",
      brand: "Sample Valley",
      size: "1 each",
      regular: 0.5,
      produce: true,
    });
    const result = pickLine(
      input({
        itemKey: "lemon",
        itemTypeKey: "produce",
        need,
        products: [bag, each],
        ratings: [rated(bag, "approved")],
      }),
    );
    expect(result).toMatchObject({ defaultUpc: bag.upc, reviewReason: "ambiguousUnits", offer: null });
  });

  it("never offers a rejected product, which stays a candidate", () => {
    const usual = milk("Example Farms", 4.0);
    const rejected = milk("Sample Valley", 2.0);
    const result = pickLine(
      input({ products: [usual, rejected], ratings: [rated(usual, "approved"), rated(rejected, "rejected")] }),
    );
    expect(result.offer).toBeNull();
    expect(result.candidates.find((candidate) => candidate.upc === rejected.upc)).toMatchObject({
      approval: "rejected",
      eligible: true,
    });
  });
});

describe("pickLine: tried products", () => {
  it("never picks or offers a tried product, even the cheapest, and asks about it", () => {
    const usual = milk("Example Farms", 4.0);
    const tried = milk("Sample Valley", 2.5);
    const result = pickLine(
      input({ products: [usual, tried], ratings: [rated(usual, "approved"), rated(tried, "tried")] }),
    );
    expect(result).toMatchObject({ defaultUpc: usual.upc, offer: null });
    expect(result.rate).toEqual({ upc: tried.upc, brand: tried.brand, description: tried.description });
  });

  it("asks about the most recently tried, even when the store no longer has it", () => {
    const gone = { upc: "0009999999999", brand: "Testwood", description: "Testwood® 2% Reduced Fat Milk" };
    const older = { upc: "0009999999998", brand: "Testwood", description: "Testwood® Whole Milk" };
    const result = pickLine(input({ ratings: [rated(older, "tried", inDays(-9)), rated(gone, "tried", inDays(-2))] }));
    expect(result.rate).toEqual(gone);
    expect(result.reviewReason).toBe("noMatch");
  });

  it("with only tried and rejected products, picks nothing", () => {
    const tried = milk("Example Farms", 3.99);
    const rejected = milk("Sample Valley", 3.49);
    const result = pickLine(
      input({ products: [tried, rejected], ratings: [rated(tried, "tried"), rated(rejected, "rejected")] }),
    );
    expect(result).toMatchObject({ defaultUpc: null, pick: null, reviewReason: "onlyAvoided" });
  });
});

describe("pickLine: receipt codes", () => {
  it("matches a receipt's PLU to Kroger's 13-digit form through a rating", () => {
    const bananas = product({
      description: "Bananas",
      upc: "0000000004011",
      size: "1 lb",
      soldBy: "WEIGHT",
      regular: 0.59,
      produce: true,
    });
    const result = pickLine(
      input({
        itemKey: "banana",
        itemTypeKey: "produce",
        need: needAmount({ numeric: 2, unit: "lb" }),
        products: [bananas],
        ratings: [{ upc: "4011", brand: null, description: null, status: "approved", updatedAt: inDays(-1) }],
      }),
    );
    expect(result).toMatchObject({ defaultUpc: bananas.upc, pick: "approved", packageCount: 2 });
    expect(result.candidates[0]).toMatchObject({ approval: "approved", byWeight: true });
  });

  it("matches a receipt's 12-digit UPC with its check digit through history, whatever the matcher says", () => {
    const cereal = product({
      description: "Example Oat Crunch",
      brand: "Example",
      upc: "0001234567890",
      size: "12 oz",
    });
    const base = input({ itemKey: "cereal", itemTypeKey: "cereal", need: null, products: [cereal] });
    expect(pickLine(base).reviewReason).toBe("noMatch");
    const result = pickLine({ ...base, history: [{ upc: "012345678905", brand: null, count: 3 }] });
    expect(result).toMatchObject({ defaultUpc: cereal.upc, pick: "confirmBrand" });
    expect(result.candidates[0].bought).toBe(true);
  });

  it("counts a rated product as relevant despite the matcher", () => {
    const cereal = product({ description: "Example Oat Crunch", brand: "Example", size: "12 oz" });
    const result = pickLine(
      input({
        itemKey: "cereal",
        itemTypeKey: "cereal",
        need: null,
        products: [cereal],
        ratings: [rated(cereal, "approved")],
      }),
    );
    expect(result).toMatchObject({ defaultUpc: cereal.upc, pick: "approved", reviewReason: "noAmount" });
  });
});

describe("pickLine: nothing approved", () => {
  const cheapest = () => milk("Sample Valley", 2.99);
  const store = () => product({ description: "Kroger® 2% Reduced Fat Milk", brand: "Kroger", regular: 3.29 });
  const organic = () =>
    product({
      description: "Example Farms® Organic 2% Reduced Fat Milk",
      brand: "Example Farms",
      regular: 4.99,
      tags: ["organic"],
    });

  it("picks the cheapest with no tier, as new for you", () => {
    const products = [cheapest(), store(), organic()];
    expect(pickLine(input({ products }))).toMatchObject({ defaultUpc: products[0].upc, pick: "newForYou" });
  });

  it("picks by the quality tier before price", () => {
    const products = [cheapest(), store(), organic()];
    expect(pickLine(input({ products, rule: ruleFor("milk", { qualityTier: "storeBrand" }) })).defaultUpc).toBe(
      products[1].upc,
    );
    expect(pickLine(input({ products, rule: ruleFor("milk", { qualityTier: "organic" }) })).defaultUpc).toBe(
      products[2].upc,
    );
    expect(pickLine(input({ products, rule: ruleFor("milk", { qualityTier: "nameBrand" }) })).defaultUpc).toBe(
      products[0].upc,
    );
  });

  it("picks by prefer tags and brands before the tier", () => {
    const products = [cheapest(), store(), organic()];
    const preferBrand = ruleFor("milk", { qualityTier: "storeBrand", preferBrands: ["example farms"] });
    expect(pickLine(input({ products, rule: preferBrand })).defaultUpc).toBe(products[2].upc);
    const preferTag = ruleFor("milk", { qualityTier: "storeBrand", preferTags: ["organic"] });
    expect(pickLine(input({ products, rule: preferTag })).defaultUpc).toBe(products[2].upc);
  });

  it("picks a brand from history to confirm, before anything new", () => {
    const products = [cheapest(), store(), organic()];
    const result = pickLine(
      input({
        products,
        rule: ruleFor("milk", { qualityTier: "organic" }),
        history: [{ upc: null, brand: "SAMPLE VALLEY", count: 4 }],
      }),
    );
    expect(result).toMatchObject({ defaultUpc: products[0].upc, pick: "confirmBrand", status: "matched" });
  });
});

describe("pickLine: no pick", () => {
  it("is noMatch with nothing relevant", () => {
    const juice = product({ description: "Testwood Orange Juice", brand: "Testwood" });
    expect(pickLine(input({ products: [juice] }))).toMatchObject({
      status: "needsReview",
      reviewReason: "noMatch",
      defaultUpc: null,
      candidates: [],
      packageCount: 1,
      surplusNote: null,
    });
  });

  it("is unavailable when nothing relevant is in stock with pickup and a price", () => {
    const products = [
      milk("Example Farms", 3.99, { stockLevel: KROGER_STOCK_LEVELS.out }),
      milk("Sample Valley", 3.49, { curbside: false }),
      milk("Testwood", 0, { regular: null }),
    ];
    const result = pickLine(input({ products, ratings: [rated(products[0], "approved")] }));
    expect(result.reviewReason).toBe("unavailable");
    expect(result.candidates.map((candidate) => candidate.unavailableReason).sort()).toEqual([
      "noPickup",
      "outOfStock",
      "unpriced",
    ]);
  });

  it("is ruleUnmet when what's in stock lacks a required tag", () => {
    const products = [
      milk("Example Farms", 3.99, { stockLevel: KROGER_STOCK_LEVELS.out }),
      milk("Sample Valley", 3.49),
    ];
    const result = pickLine(input({ products, rule: ruleFor("milk", { require: ["organic"] }) }));
    expect(result.reviewReason).toBe("ruleUnmet");
    expect(result.candidates.find((candidate) => candidate.upc === products[1].upc)).toMatchObject({
      eligible: false,
      unavailableReason: "ruleUnmet",
    });
  });

  it("picks a product that carries the required tag", () => {
    const plain = milk("Sample Valley", 3.49);
    const organic = milk("Example Farms", 4.99, { tags: ["organic"] });
    const result = pickLine(input({ products: [plain, organic], rule: ruleFor("milk", { require: ["organic"] }) }));
    expect(result.defaultUpc).toBe(organic.upc);
  });
});

describe("pickLine: relevance", () => {
  it("counts every product when relevance is waived, for the user's own search, but not an ineligible one", () => {
    const paper = product({ description: "Example Soft Bath Tissue Mega Roll", brand: "Example", size: "12 ct" });
    const gone = product({ description: "Sample Bath Tissue", brand: "Sample", size: "12 ct", curbside: false });
    const searched = input({ itemKey: "tp", itemTypeKey: null, need: null, products: [paper, gone] });
    expect(pickLine(searched).reviewReason).toBe("noMatch");
    const waived = pickLine({ ...searched, relevance: "waived" });
    expect(upcs(waived.candidates)).toEqual([paper.upc, gone.upc]);
    expect(waived.candidates.map((candidate) => candidate.eligible)).toEqual([true, false]);
    expect(waived).toMatchObject({ defaultUpc: paper.upc, pick: "newForYou" });
    expect(pickLine({ ...searched, relevance: "waived", approvedOnly: true })).toMatchObject({
      defaultUpc: null,
      status: "needsReview",
      reviewReason: "chooseOne",
    });
  });

  const roast = () =>
    product({
      description: "Sample Valley Pork Shoulder Roast",
      brand: "Sample Valley",
      size: "1 lb",
      soldBy: "WEIGHT",
    });

  it("counts an ambiguous match only when the product check says yes", () => {
    const products = [roast()];
    const base = input({
      itemKey: "pork shoulder",
      itemTypeKey: null,
      need: needAmount({ numeric: 3, unit: "lb" }),
      products,
    });
    expect(pickLine(base).reviewReason).toBe("noMatch");
    const yes = pickLine({ ...base, sameItem: (productId) => productId === products[0].productId });
    expect(yes).toMatchObject({ defaultUpc: products[0].upc, pick: "newForYou", packageCount: 3 });
  });

  it("lists a product found by two searches once", () => {
    const one = milk("Example Farms", 3.99);
    expect(pickLine(input({ products: [one, { ...one }] })).candidates).toHaveLength(1);
  });
});

describe("pickLine: amounts", () => {
  it("allows less surplus for a perishable item than a pantry one", () => {
    const need = needAmount({ numeric: 1.6, unit: "lb" });
    const thighs = (size: string, regular: number) =>
      product({ description: "Example Farms Boneless Skinless Chicken Thighs", brand: "Example Farms", size, regular });
    const small = thighs("1 lb", 5.0);
    const big = thighs("2.25 lb", 6.0);
    const chicken = pickLine(
      input({
        itemKey: "chicken thigh",
        itemTypeKey: "chicken",
        need,
        products: [small, big],
        ratings: [rated(small, "approved")],
      }),
    );
    expect(chicken).toMatchObject({ defaultUpc: small.upc, packageCount: 2, surplusNote: "Buying 2 lb for 1.6 lb" });

    const rice = (size: string, regular: number) =>
      product({ description: "Sample Valley Long Grain White Rice", brand: "Sample Valley", size, regular });
    const smallRice = rice("1 lb", 5.0);
    const bigRice = rice("2.25 lb", 6.0);
    const pantry = pickLine(
      input({
        itemKey: "rice",
        itemTypeKey: "rice",
        need,
        products: [smallRice, bigRice],
        ratings: [rated(smallRice, "approved")],
      }),
    );
    expect(pantry).toMatchObject({
      defaultUpc: bigRice.upc,
      packageCount: 1,
      surplusNote: "Buying 2.25 lb for 1.6 lb",
    });
  });

  it("keeps the least surplus when none is small", () => {
    const need = needAmount({ numeric: 1, unit: "lb" });
    const two = product({
      description: "Sample Valley Long Grain White Rice",
      brand: "Sample Valley",
      size: "2 lb",
      regular: 3.0,
    });
    const five = product({
      description: "Sample Valley Long Grain White Rice",
      brand: "Sample Valley",
      size: "5 lb",
      regular: 5.0,
    });
    const result = pickLine(
      input({ itemKey: "rice", itemTypeKey: "rice", need, products: [two, five], ratings: [rated(two, "approved")] }),
    );
    expect(result).toMatchObject({ defaultUpc: two.upc, status: "matched" });
  });

  it("keeps a pick whose units don't compare, as ambiguousUnits", () => {
    const lemons = product({
      description: "Example Farms Lemons 2 lb Bag",
      brand: "Example Farms",
      size: "2 lb bag",
      produce: true,
    });
    const result = pickLine(
      input({
        itemKey: "lemon",
        itemTypeKey: "produce",
        need: needAmount({ numeric: 3, unit: "" }),
        products: [lemons],
        ratings: [rated(lemons, "approved")],
      }),
    );
    expect(result).toMatchObject({
      status: "needsReview",
      reviewReason: "ambiguousUnits",
      defaultUpc: lemons.upc,
      packageCount: 1,
    });
  });

  it("picks a size whose units compare with the need over a cheaper one per unit that doesn't", () => {
    const need = needAmount({ numeric: 3, unit: "" });
    const each = product({ description: "Lemon", size: "1 each", regular: 0.79, produce: true });
    const bag = product({
      description: "Example Farms Lemons",
      brand: "Example Farms",
      size: "2 lb bag",
      regular: 3.99,
      produce: true,
    });
    const ratings = [rated(each, "approved"), rated(bag, "approved")];
    const approved = pickLine(
      input({ itemKey: "lemon", itemTypeKey: "produce", need, products: [bag, each], ratings }),
    );
    expect(approved).toMatchObject({ defaultUpc: each.upc, packageCount: 3, status: "matched", reviewReason: null });

    // New for you too.
    const fresh = pickLine(
      input({ itemKey: "lemon", itemTypeKey: "produce", need, products: [bag, each], ratings: [] }),
    );
    expect(fresh).toMatchObject({ defaultUpc: each.upc, packageCount: 3, pick: "newForYou" });

    // Even when the size that compares buys a lot more: its surplus can be shown, a guess can't.
    const dozen = product({
      description: "Sample Valley Lemons",
      brand: "Sample Valley",
      size: "12 ct",
      regular: 5.99,
      produce: true,
    });
    const larger = pickLine(
      input({
        itemKey: "lemon",
        itemTypeKey: "produce",
        need,
        products: [bag, dozen],
        ratings: [rated(bag, "approved"), rated(dozen, "approved")],
      }),
    );
    expect(larger).toMatchObject({
      defaultUpc: dozen.upc,
      reviewReason: "largeSurplus",
      surplusNote: "Buying 12 for 3",
    });
  });

  it(`asks for a look when the need takes more than ${CART_PACKAGE_COUNT_MAX} packages, as capped`, () => {
    const can = product({
      description: "Sample Valley Diced Tomatoes",
      brand: "Sample Valley",
      size: "1 ct",
      regular: 1.0,
    });
    const result = pickLine(
      input({
        itemKey: "diced tomato",
        itemTypeKey: null,
        need: needAmount({ numeric: 30, unit: "" }),
        products: [can],
        ratings: [rated(can, "approved")],
      }),
    );
    expect(result).toMatchObject({
      status: "needsReview",
      reviewReason: "capped",
      packageCount: CART_PACKAGE_COUNT_MAX,
      surplusNote: null,
    });
  });

  it("picks a size that covers the need over a cheaper one capped short of it", () => {
    const tomatoes = (size: string, regular: number) =>
      product({ description: "Sample Valley Diced Tomatoes", brand: "Sample Valley", size, regular });
    const single = tomatoes("1 ct", 0.5);
    const case12 = tomatoes("12 ct", 9.0);
    const result = pickLine(
      input({
        itemKey: "diced tomato",
        itemTypeKey: null,
        need: needAmount({ numeric: 30, unit: "" }),
        products: [single, case12],
        ratings: [rated(single, "approved")],
      }),
    );
    expect(result).toMatchObject({ defaultUpc: case12.upc, packageCount: 3, reviewReason: null });
  });

  it("keeps a pick with no amount, as noAmount", () => {
    const usual = milk("Example Farms", 3.99);
    const result = pickLine(input({ need: null, products: [usual], ratings: [rated(usual, "approved")] }));
    expect(result).toMatchObject({
      status: "needsReview",
      reviewReason: "noAmount",
      defaultUpc: usual.upc,
      packageCount: 1,
    });
  });

  it("keeps a pick that buys far more than the need, as largeSurplus", () => {
    const usual = milk("Example Farms", 3.99);
    const result = pickLine(
      input({ need: needAmount({ numeric: 2, unit: "cups" }), products: [usual], ratings: [rated(usual, "approved")] }),
    );
    expect(result).toMatchObject({
      status: "needsReview",
      reviewReason: "largeSurplus",
      defaultUpc: usual.upc,
      surplusNote: "Buying 16 cups for 2 cups",
    });
  });
});

describe("pickLine: candidates", () => {
  it("lists the default, the offer and the product to rate first, then the rest, ineligible last", () => {
    const usual = milk("Example Farms", 4.0);
    const offer = milk("Sample Valley", 3.0);
    const tried = milk("Testwood", 3.5);
    const others = [3.6, 3.7].map((price, index) => milk(`Placeholder ${index}`, price));
    const gone = milk("Example Dairy", 2.0, { stockLevel: KROGER_STOCK_LEVELS.out });
    const noPickup = milk("Sample Dairy", 2.5, { curbside: false });
    const result = pickLine(
      input({
        products: [gone, noPickup, ...others, tried, offer, usual],
        ratings: [rated(usual, "approved"), rated(tried, "tried")],
      }),
    );
    expect(upcs(result.candidates)).toEqual([
      usual.upc,
      offer.upc,
      tried.upc,
      others[0].upc,
      others[1].upc,
      noPickup.upc,
      gone.upc,
    ]);
  });

  it(`keeps at most ${CART_CANDIDATES_MAX}`, () => {
    const products = Array.from({ length: 12 }, (_, index) => milk(`Placeholder ${index}`, 3 + index / 100));
    expect(pickLine(input({ products })).candidates).toHaveLength(CART_CANDIDATES_MAX);
  });

  it("shows Kroger's prices: the promo while it's current, and its last day in the store's zone", () => {
    const onSale = milk("Example Farms", 4.29, { promo: 3.49, expiresAt: "2026-12-20T04:59:59.000Z" });
    const [candidate] = pickLine(input({ products: [onSale] })).candidates;
    expect(candidate).toMatchObject({ price: 3.49, promoPrice: 3.49, regularPrice: 4.29, promoEndsDay: "2026-12-19" });
    const hidden = pickLine(input({ products: [onSale], showSavings: false })).candidates[0];
    expect(hidden).toMatchObject({ price: 3.49, promoPrice: 3.49, regularPrice: null });
  });

  it("gives no last day to a promo with no stated end, and the regular price to an expired one", () => {
    const farOut = milk("Example Farms", 4.29, { promo: 3.49, expiresAt: inDays(400) });
    expect(pickLine(input({ products: [farOut] })).candidates[0]).toMatchObject({ price: 3.49, promoEndsDay: null });
    const expired = milk("Sample Valley", 4.29, { promo: 3.49, expiresAt: inDays(-1) });
    expect(pickLine(input({ products: [expired] })).candidates[0]).toMatchObject({
      price: 4.29,
      promoPrice: null,
      regularPrice: 4.29,
      promoEndsDay: null,
    });
  });
});

describe("repickLine", () => {
  const basis: LineBasis = {
    id: "line-1",
    todoId: "507f1f77bcf86cd799439011",
    title: "Milk",
    itemKey: "milk",
    need: needAmount({ numeric: 1, unit: "gal" }),
    needText: "1 gal",
    taskActive: true,
  };

  function setUp() {
    const usual = milk("Example Farms", 4.0);
    const offer = milk("Sample Valley", 3.0);
    const other = milk("Testwood", 3.9);
    const context = input({ products: [usual, offer, other], ratings: [rated(usual, "approved")] });
    const line = lineFromPick(basis, pickLine(context));
    return { usual, offer, other, context, line };
  }

  it("starts a line with the default chosen and nothing reviewed", () => {
    const { usual, offer, line } = setUp();
    expect(line).toMatchObject({
      status: "matched",
      selectedUpc: usual.upc,
      chosenBy: "default",
      reviewed: false,
      offer: { upc: offer.upc, savingPerLine: 1 },
      sendResult: null,
      selected: null,
    });
  });

  it("changes nothing when nothing changed", () => {
    const { line, context } = setUp();
    expect(repickLine(line, { kind: "refresh" }, context)).toEqual(line);
  });

  it("moves the default after a thumbs up", () => {
    const { offer, line, context } = setUp();
    const next = repickLine(
      line,
      { kind: "refresh" },
      { ...context, ratings: [...context.ratings, rated(offer, "approved")] },
    );
    expect(next).toMatchObject({ selectedUpc: offer.upc, chosenBy: "default", pick: "approved", offer: null });
  });

  it("takes the offer this once", () => {
    const { offer, line, context } = setUp();
    const next = repickLine(line, { kind: "choose", upc: offer.upc }, context);
    expect(next).toMatchObject({ selectedUpc: offer.upc, chosenBy: "offer", reviewed: true, offer: null });
    expect(reviewGroup(next)).toBe("ready");
    expect(repickLine(next, { kind: "refresh" }, context).offer).toBeNull();
  });

  it("offers nothing once the user swaps: a saving would be against a product not in the cart", () => {
    const { other, line, context } = setUp();
    const swapped = repickLine(line, { kind: "choose", upc: other.upc }, context);
    expect(swapped).toMatchObject({ selectedUpc: other.upc, offer: null });
  });

  it("chooses a product rated down or avoided since the candidate was stored, for this cart (Pick this time)", () => {
    const { other, line, context } = setUp();
    const avoiding = { ...context, rule: ruleFor("milk", { avoidBrands: ["Testwood"] }) };
    expect(line.candidates.find((candidate) => candidate.upc === other.upc)?.avoided).toBe(false);
    const rejecting = { ...context, ratings: [...context.ratings, rated(other, "rejected")] };
    for (const ruledOut of [avoiding, rejecting]) {
      const chosen = repickLine(line, { kind: "choose", upc: other.upc }, ruledOut);
      expect(chosen).toMatchObject({ selectedUpc: other.upc, chosenBy: "swap", reviewed: true });
      expect(repickLine(chosen, { kind: "refresh" }, ruledOut)).toMatchObject({ selectedUpc: other.upc });
      // The rating and the rule stand: a new pick doesn't take it.
      expect(pickLine(ruledOut).defaultUpc).not.toBe(other.upc);
    }
  });

  it("stays capped after any later change, so a short buy is never sent unlooked at", () => {
    const can = product({
      description: "Sample Valley Diced Tomatoes",
      brand: "Sample Valley",
      size: "1 ct",
      regular: 1.0,
    });
    const context = input({
      itemKey: "diced tomato",
      itemTypeKey: null,
      need: needAmount({ numeric: 30, unit: "" }),
      products: [can],
      ratings: [rated(can, "approved")],
    });
    const line = lineFromPick({ ...basis, itemKey: "diced tomato" }, pickLine(context));
    expect(line.reviewReason).toBe("capped");
    const skipped = repickLine(line, { kind: "skip", reason: "haveIt" }, context);
    for (const next of [
      repickLine(line, { kind: "refresh" }, context),
      repickLine(skipped, { kind: "unskip" }, context),
    ]) {
      expect(next).toMatchObject({
        status: "needsReview",
        reviewReason: "capped",
        packageCount: CART_PACKAGE_COUNT_MAX,
      });
      expect(wouldSend(next)).toBe(false);
    }
    const counted = repickLine(line, { kind: "count", packageCount: CART_PACKAGE_COUNT_MAX }, context);
    expect(counted).toMatchObject({ reviewReason: null, countSetByUser: true });
  });

  it("keeps notSearched until a search, rather than saying nothing matched", () => {
    const { line, context } = setUp();
    const unsearched: CartLine = {
      ...line,
      status: "needsReview",
      reviewReason: "notSearched",
      candidates: [],
      selectedUpc: null,
      chosenBy: null,
      offer: null,
    };
    const skipped = repickLine(unsearched, { kind: "skip", reason: "haveIt" }, context);
    expect(skipped.reviewReason).toBe("notSearched");
    expect(repickLine(skipped, { kind: "unskip" }, context)).toMatchObject({
      status: "needsReview",
      reviewReason: "notSearched",
    });
    expect(repickLine(unsearched, { kind: "refresh" }, context).reviewReason).toBe("notSearched");
    const empty = pickLine({ ...context, products: [] });
    expect(repickLine(unsearched, { kind: "search", term: "milk", result: empty }, context).reviewReason).toBe(
      "noMatch",
    );
  });

  it("swaps to another candidate, and keeps it after a refresh", () => {
    const { other, line, context } = setUp();
    const swapped = repickLine(line, { kind: "choose", upc: other.upc }, context);
    expect(swapped).toMatchObject({ selectedUpc: other.upc, chosenBy: "swap", reviewed: true });
    expect(repickLine(swapped, { kind: "refresh" }, context)).toMatchObject({
      selectedUpc: other.upc,
      chosenBy: "swap",
    });
  });

  it("drops a swap the user then rates down, back to the default", () => {
    const { usual, other, line, context } = setUp();
    const swapped = repickLine(line, { kind: "choose", upc: other.upc }, context);
    const rejecting = { ...context, ratings: [...context.ratings, rated(other, "rejected")] };
    const next = repickLine(swapped, { kind: "rate", upc: other.upc, rating: "down" }, rejecting);
    expect(next).toMatchObject({ selectedUpc: usual.upc, chosenBy: "default", reviewed: false });
  });

  it("keeps a swap through a rating of another product", () => {
    const { offer, other, line, context } = setUp();
    const swapped = repickLine(line, { kind: "choose", upc: other.upc }, context);
    const rejecting = { ...context, ratings: [...context.ratings, rated(offer, "rejected")] };
    expect(repickLine(swapped, { kind: "rate", upc: offer.upc, rating: "down" }, rejecting)).toMatchObject({
      selectedUpc: other.upc,
      chosenBy: "swap",
    });
  });

  it("keeps a swap a rule then avoids: the user's own choice stands for this cart", () => {
    const { other, line, context } = setUp();
    const swapped = repickLine(line, { kind: "choose", upc: other.upc }, context);
    const next = repickLine(
      swapped,
      { kind: "refresh" },
      { ...context, rule: ruleFor("milk", { avoidBrands: ["Testwood"] }) },
    );
    expect(next).toMatchObject({ selectedUpc: other.upc, chosenBy: "swap" });
  });

  it("drops a product picked this time on keep usual", () => {
    const { usual, other, line, context } = setUp();
    const rejecting = { ...context, ratings: [...context.ratings, rated(other, "rejected")] };
    const chosen = repickLine(line, { kind: "choose", upc: other.upc }, rejecting);
    expect(repickLine(chosen, { kind: "keepUsual" }, rejecting)).toMatchObject({
      selectedUpc: usual.upc,
      chosenBy: "default",
    });
  });

  it("ignores a choice that can't be sent (out of stock, no pickup, unpriced); takes a rejected or avoided one", () => {
    const usual = milk("Example Farms", 4.0);
    const gone = milk("Sample Valley", 3.0, { stockLevel: KROGER_STOCK_LEVELS.out });
    const noPickup = milk("Sample Dairy", 3.0, { curbside: false });
    const unpriced = milk("Example Dairy", 3.0, { regular: null });
    const rejected = milk("Testwood", 3.0);
    const avoided = milk("Placeholder", 3.0);
    const context = input({
      products: [usual, gone, noPickup, unpriced, rejected, avoided],
      ratings: [rated(usual, "approved"), rated(rejected, "rejected")],
      rule: ruleFor("milk", { avoidBrands: ["Placeholder"] }),
    });
    const line = lineFromPick(basis, pickLine(context));
    const stored = (upc: string) => line.candidates.find((candidate) => candidate.upc === upc)!;
    for (const refused of [gone, noPickup, unpriced]) {
      expect(isSendable(stored(refused.upc)), refused.brand!).toBe(false);
      expect(isChoosable(stored(refused.upc)), refused.brand!).toBe(false);
      expect(repickLine(line, { kind: "choose", upc: refused.upc }, context), refused.brand!).toBe(line);
    }
    for (const ruledOut of [rejected, avoided]) {
      expect(isSendable(stored(ruledOut.upc)), ruledOut.brand!).toBe(true);
      expect(isChoosable(stored(ruledOut.upc)), ruledOut.brand!).toBe(false);
      expect(repickLine(line, { kind: "choose", upc: ruledOut.upc }, context), ruledOut.brand!).toMatchObject({
        selectedUpc: ruledOut.upc,
        chosenBy: "swap",
      });
    }
  });

  it("lets the user choose a product missing a required tag", () => {
    const plain = milk("Example Farms", 4.0);
    const context = input({ products: [plain], rule: ruleFor("milk", { require: ["organic"] }) });
    const line = lineFromPick(basis, pickLine(context));
    expect(line).toMatchObject({ selectedUpc: null, reviewReason: "ruleUnmet" });
    const chosen = repickLine(line, { kind: "choose", upc: plain.upc }, context);
    expect(chosen).toMatchObject({ selectedUpc: plain.upc, chosenBy: "swap", status: "matched", reviewed: true });
    expect(wouldSend(chosen)).toBe(true);
  });

  it("ignores a choice that isn't a candidate", () => {
    const { line, context } = setUp();
    expect(repickLine(line, { kind: "choose", upc: "0007777777777" }, context)).toBe(line);
  });

  it("keeps a count the user set, and says what it buys", () => {
    const { line, context } = setUp();
    const counted = repickLine(line, { kind: "count", packageCount: 3 }, context);
    expect(counted).toMatchObject({
      packageCount: 3,
      countSetByUser: true,
      reviewed: true,
      surplusNote: "Buying 3 gal for 1 gal",
    });
    expect(repickLine(counted, { kind: "refresh" }, context).packageCount).toBe(3);
  });

  it("works out a new count when the user swaps to another size", () => {
    const thighs = (size: string, regular: number) =>
      product({ description: "Example Farms Boneless Skinless Chicken Thighs", brand: "Example Farms", size, regular });
    const one = thighs("1 lb", 4.0);
    const five = thighs("5 lb", 17.0);
    const sibling = thighs("1 lb", 4.2);
    const context = input({
      itemKey: "chicken thigh",
      itemTypeKey: "chicken",
      need: needAmount({ numeric: 3, unit: "lb" }),
      products: [one, five, sibling],
      ratings: [rated(one, "approved")],
    });
    const line = lineFromPick({ ...basis, itemKey: "chicken thigh" }, pickLine(context));
    expect(line).toMatchObject({ selectedUpc: one.upc, packageCount: 3 });
    const counted = repickLine(line, { kind: "count", packageCount: 4 }, context);
    expect(repickLine(counted, { kind: "choose", upc: sibling.upc }, context)).toMatchObject({
      packageCount: 4,
      countSetByUser: true,
    });
    expect(repickLine(counted, { kind: "choose", upc: five.upc }, context)).toMatchObject({
      selectedUpc: five.upc,
      packageCount: 1,
      countSetByUser: false,
    });
  });

  it("isn't reviewed when the product the user chose needs a look of its own", () => {
    const thighs = (size: string, regular: number) =>
      product({ description: "Example Farms Boneless Skinless Chicken Thighs", brand: "Example Farms", size, regular });
    const one = thighs("1 lb", 4.0);
    const five = thighs("5 lb", 17.0);
    const context = input({
      itemKey: "chicken thigh",
      itemTypeKey: "chicken",
      need: needAmount({ numeric: 1, unit: "lb" }),
      products: [one, five],
      ratings: [rated(one, "approved")],
    });
    const line = lineFromPick({ ...basis, itemKey: "chicken thigh" }, pickLine(context));
    const chosen = repickLine(line, { kind: "choose", upc: five.upc }, context);
    expect(chosen).toMatchObject({ selectedUpc: five.upc, reviewReason: "largeSurplus", reviewed: false });
    expect(reviewGroup(chosen)).toBe("needsReview");
    expect(wouldSend(chosen)).toBe(false);
    expect(reviewGroup(repickLine(chosen, { kind: "confirm" }, context))).toBe("ready");
  });

  it("is no longer reviewed when a rating moves its product", () => {
    const { usual, line, context } = setUp();
    const confirmed = repickLine(line, { kind: "confirm" }, context);
    expect(confirmed.reviewed).toBe(true);
    const next = repickLine(confirmed, { kind: "refresh" }, { ...context, ratings: [rated(usual, "rejected")] });
    expect(next.selectedUpc).not.toBe(usual.upc);
    expect(next.reviewed).toBe(false);
  });

  it("skips and unskips", () => {
    const { line, context } = setUp();
    const skipped = repickLine(line, { kind: "skip", reason: "haveIt" }, context);
    expect(skipped).toMatchObject({ status: "skipped", skipReason: "haveIt" });
    expect(reviewGroup(skipped)).toBe("skipped");
    expect(repickLine(skipped, { kind: "unskip" }, context)).toMatchObject({ status: "matched", skipReason: null });
  });

  it("answers the offer with keep usual", () => {
    const { usual, line, context } = setUp();
    expect(reviewGroup(line)).toBe("question");
    const kept = repickLine(line, { kind: "keepUsual" }, context);
    expect(kept).toMatchObject({ selectedUpc: usual.upc, reviewed: true });
    expect(reviewGroup(kept)).toBe("ready");
  });

  it("goes back to the usual with keep usual after taking the offer", () => {
    const { usual, offer, line, context } = setUp();
    const taken = repickLine(line, { kind: "choose", upc: offer.upc }, context);
    const kept = repickLine(taken, { kind: "keepUsual" }, context);
    expect(kept).toMatchObject({ selectedUpc: usual.upc, chosenBy: "default", reviewed: true });
    expect(kept.offer?.upc).toBe(offer.upc);
    expect(reviewGroup(kept)).toBe("ready");
  });

  it("doesn't let keep usual confirm an amount the user wasn't asked about", () => {
    const { usual, offer, context } = setUp();
    const noAmount = { ...context, need: null };
    const line = lineFromPick({ ...basis, need: null, needText: null }, pickLine(noAmount));
    expect(line).toMatchObject({ reviewReason: "noAmount", offer: { upc: offer.upc } });
    const kept = repickLine(line, { kind: "keepUsual" }, noAmount);
    expect(kept).toMatchObject({ selectedUpc: usual.upc, reviewed: false });
    expect(reviewGroup(kept)).toBe("needsReview");
    expect(wouldSend(kept)).toBe(false);
    const confirmed = repickLine(line, { kind: "confirm" }, noAmount);
    expect(repickLine(confirmed, { kind: "keepUsual" }, noAmount).reviewed).toBe(true);
  });

  it("answers the offer with keep usual on a line that still needs a look, and doesn't ask it again", () => {
    const { usual, offer, other, context } = setUp();
    const noAmount = { ...context, need: null };
    const line = lineFromPick({ ...basis, need: null, needText: null }, pickLine(noAmount));
    expect(line.offer?.upc).toBe(offer.upc);
    const kept = repickLine(line, { kind: "keepUsual" }, noAmount);
    expect(kept).toMatchObject({ selectedUpc: usual.upc, reviewReason: "noAmount", reviewed: false, offer: null });
    // Skipped and added back, or another product rated: still answered.
    const skipped = repickLine(kept, { kind: "skip", reason: "haveIt" }, noAmount);
    expect(repickLine(skipped, { kind: "unskip" }, noAmount).offer).toBeNull();
    const rejecting = { ...noAmount, ratings: [...noAmount.ratings, rated(other, "rejected")] };
    expect(repickLine(kept, { kind: "rate", upc: other.upc, rating: "down" }, rejecting).offer).toBeNull();
    // A new default is a new question.
    const approving = { ...noAmount, ratings: [rated(usual, "rejected"), rated(other, "approved")] };
    expect(repickLine(kept, { kind: "rate", upc: usual.upc, rating: "down" }, approving)).toMatchObject({
      selectedUpc: other.upc,
      offer: { upc: offer.upc },
    });
  });

  it("takes a search's candidates, picks none the user hasn't approved, and a choice from them is by search", () => {
    const { line, context } = setUp();
    const oat = product({
      description: "Sample Valley Oat Milk Original",
      brand: "Sample Valley",
      regular: 4.49,
      size: "64 fl oz",
    });
    const searchContext = { ...context, products: [oat], relevance: "waived" as const, approvedOnly: true };
    const searched = repickLine(line, { kind: "search", term: "oat milk", result: pickLine(searchContext) }, context);
    expect(searched).toMatchObject({
      searchTerm: "oat milk",
      selectedUpc: null,
      chosenBy: null,
      status: "needsReview",
      reviewReason: "chooseOne",
    });
    expect(upcs(searched.candidates)).toEqual([oat.upc]);
    const chosen = repickLine(searched, { kind: "choose", upc: oat.upc }, context);
    expect(chosen).toMatchObject({ selectedUpc: oat.upc, chosenBy: "search", status: "matched" });
    // Still only the user's choice after a refresh: the search line picks nothing new by itself.
    expect(repickLine(chosen, { kind: "refresh" }, context)).toMatchObject({
      selectedUpc: oat.upc,
      chosenBy: "search",
    });
  });

  it("picks an approved product from a search, and nothing else, even after a later change", () => {
    const { line, usual, context } = setUp();
    const cheaper = milk("Testwood", 2.5);
    const result = pickLine({ ...context, products: [usual, cheaper], relevance: "waived", approvedOnly: true });
    const searched = repickLine(line, { kind: "search", term: "two percent", result }, context);
    expect(searched).toMatchObject({ selectedUpc: usual.upc, pick: "approved", searchTerm: "two percent" });
    const unrated = { ...context, ratings: [] };
    expect(repickLine(searched, { kind: "refresh" }, unrated)).toMatchObject({
      selectedUpc: null,
      reviewReason: "chooseOne",
    });
  });

  it("searches the item's own term again as a build would: picks as usual and keeps no search term", () => {
    const { line, offer, other, context } = setUp();
    const unrated = { ...context, ratings: [] };
    const result = pickLine({ ...unrated, products: [offer, other] });
    const searched = repickLine(line, { kind: "search", term: null, result }, unrated);
    expect(searched).toMatchObject({ searchTerm: null, selectedUpc: offer.upc, pick: "newForYou", status: "matched" });
  });

  it("stops asking about a tried product once it's rated", () => {
    const usual = milk("Example Farms", 4.0);
    const tried = milk("Sample Valley", 3.9);
    const context = input({ products: [usual, tried], ratings: [rated(usual, "approved"), rated(tried, "tried")] });
    const line = lineFromPick(basis, pickLine(context));
    expect(line.rate?.upc).toBe(tried.upc);
    expect(reviewGroup(line)).toBe("question");
    const next = repickLine(
      line,
      { kind: "refresh" },
      { ...context, ratings: [rated(usual, "approved"), rated(tried, "rejected")] },
    );
    expect(next.rate).toBeNull();
    expect(reviewGroup(next)).toBe("ready");
  });
});

describe("reviewGroup, wouldSend and estimatedTotal", () => {
  const candidate = (upc: string, price: number | null) => ({
    productId: upc,
    upc,
    brand: null,
    description: "Example Farms® 2% Reduced Fat Milk",
    size: "1 gal",
    soldBy: "UNIT",
    byWeight: false,
    price,
    promoPrice: null,
    regularPrice: price,
    promoEndsDay: null,
    stockLevel: null,
    tags: [],
    approval: "approved",
    bought: false,
    avoided: false,
    eligible: true,
    unavailableReason: null,
    packageCount: 1,
    lineCost: price,
  });

  function line(overrides: Partial<CartLine> = {}): CartLine {
    return {
      id: "line",
      todoId: "507f1f77bcf86cd799439011",
      title: "Milk",
      itemKey: "milk",
      need: null,
      needText: null,
      status: "matched",
      reviewReason: null,
      reviewed: false,
      skipReason: null,
      pick: "approved",
      chosenBy: "default",
      selectedUpc: "0000000000001",
      offer: null,
      rate: null,
      packageCount: 2,
      countSetByUser: false,
      surplusNote: null,
      searchTerm: null,
      candidates: [candidate("0000000000001", 3.99)],
      selected: null,
      sendResult: null,
      rejectCode: null,
      taskActive: true,
      ...overrides,
    };
  }

  it("groups lines for review", () => {
    expect(reviewGroup(line())).toBe("ready");
    expect(reviewGroup(line({ taskActive: false, status: "needsReview" }))).toBe("done");
    expect(reviewGroup(line({ status: "skipped", skipReason: "haveIt" }))).toBe("skipped");
    expect(reviewGroup(line({ status: "needsReview", reviewReason: "largeSurplus" }))).toBe("needsReview");
    expect(reviewGroup(line({ status: "needsReview", reviewReason: "largeSurplus", reviewed: true }))).toBe("ready");
    expect(
      reviewGroup(line({ status: "needsReview", reviewReason: "noMatch", reviewed: true, selectedUpc: null })),
    ).toBe("needsReview");
    expect(reviewGroup(line({ offer: { upc: "0000000000002", savingPerLine: 1 } }))).toBe("question");
    expect(reviewGroup(line({ pick: "confirmBrand" }))).toBe("question");
    expect(reviewGroup(line({ pick: "confirmBrand", reviewed: true }))).toBe("ready");
    // The pick is the default's: nothing to ask about a product the user chose instead.
    expect(reviewGroup(line({ pick: "confirmBrand", chosenBy: "swap" }))).toBe("ready");
    expect(reviewGroup(line({ rate: { upc: "0000000000003", brand: null, description: null }, reviewed: true }))).toBe(
      "question",
    );
  });

  it("sends only active, unskipped lines with a product, a looked-at reason and no send yet", () => {
    expect(wouldSend(line())).toBe(true);
    expect(wouldSend(line({ taskActive: false }))).toBe(false);
    expect(wouldSend(line({ status: "skipped", skipReason: "elsewhere" }))).toBe(false);
    expect(wouldSend(line({ selectedUpc: null, status: "needsReview", reviewed: true }))).toBe(false);
    expect(wouldSend(line({ status: "needsReview", reviewReason: "largeSurplus" }))).toBe(false);
    expect(wouldSend(line({ status: "needsReview", reviewReason: "largeSurplus", reviewed: true }))).toBe(true);
    expect(wouldSend(line({ sendResult: "added" }))).toBe(false);
    expect(wouldSend(line({ sendResult: "unknown" }))).toBe(false);
  });

  it("never sends a by-weight line, even confirmed, and keeps it in needs review", () => {
    const byWeight = line({ status: "needsReview", reviewReason: "byWeight", reviewed: true });
    expect(wouldSend(byWeight)).toBe(false);
    expect(reviewGroup(byWeight)).toBe("needsReview");
  });

  it("totals what Send would send, in whole cents", () => {
    const lines = [
      line(),
      line({ id: "b", selectedUpc: "0000000000004", candidates: [candidate("0000000000004", 0.1)], packageCount: 3 }),
      line({ id: "c", status: "skipped", skipReason: "haveIt" }),
      line({ id: "d", selectedUpc: "0000000000005", candidates: [candidate("0000000000005", null)] }),
    ];
    expect(estimatedTotal(lines)).toBe(8.28);
    expect(estimatedTotal([])).toBe(0);
  });

  it("totals a sent line by what was sent", () => {
    const sent = line({ candidates: [], selected: candidate("0000000000001", 2.5), sendResult: null, packageCount: 1 });
    expect(estimatedTotal([sent])).toBe(2.5);
  });
});
