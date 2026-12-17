import { describe, expect, it } from "vitest";

import * as shared from "../src";
import type { KrogerPrice } from "../src/kroger";
import {
  CART_PACKAGE_COUNT_MAX,
  currentPrice,
  describeSurplus,
  hasSmallSurplus,
  isLargeSurplus,
  isPerishable,
  lineCost,
  manualNeed,
  MEASURE_UNIT_ALIASES,
  NEED_PACKAGE_UNITS,
  needAmount,
  packageFit,
  parseProductSize,
  VOLUME_UNITS,
  WEIGHT_UNITS,
  type Need,
} from "../src/package-math";

const NOW = new Date("2026-12-16T12:00:00.000Z");
const ML_PER_FL_OZ = 29.5735295625;
const G_PER_OZ = 28.349523125;

const weight = (ounces: number) => ({ family: "weight", amount: ounces, byWeight: false });
const volume = (flOz: number) => ({ family: "volume", amount: flOz, byWeight: false });
const count = (items: number) => ({ family: "count", amount: items, byWeight: false });

describe("parseProductSize", () => {
  const cases: [string, ReturnType<typeof weight> | null][] = [
    ["16 oz", weight(16)],
    ["1 lb", weight(16)],
    ["2.5 lb", weight(40)],
    ["1 kg", weight(1000 / G_PER_OZ)],
    ["454 g", weight(454 / G_PER_OZ)],
    ["3 lb bag", weight(48)],
    ["2 lbs", weight(32)],
    ["16oz", weight(16)],
    ["1/2 gal", volume(64)],
    ["1 gal", volume(128)],
    ["17 fl oz", volume(17)],
    ["16.9 fl oz", volume(16.9)],
    ["16 fl. oz.", volume(16)],
    ["1 qt", volume(32)],
    ["1 pt", volume(16)],
    ["1 l", volume(1000 / ML_PER_FL_OZ)],
    ["500 ml", volume(500 / ML_PER_FL_OZ)],
    ["64 fl oz bottle", volume(64)],
    ["12 ct", count(12)],
    ["1 each", count(1)],
    ["1 ea", count(1)],
    ["6 pk", count(6)],
    ["1 Each", count(1)],
    ["1 dozen", count(12)],
    ["1.5 Dozen", count(18)],
    ["", null],
    ["Family Pack", null],
    ["6 ct / 16.9 fl oz", null],
    ["0 oz", null],
    ["12 widgets", null],
  ];
  for (const [size, expected] of cases) {
    it(`reads ${JSON.stringify(size)}`, () => {
      const parsed = parseProductSize(size, "UNIT");
      if (expected === null) expect(parsed).toBeNull();
      else expect(parsed).toEqual({ ...expected, amount: expect.closeTo(expected.amount, 6) as number });
    });
  }

  it("reads a product sold by weight as a pound, whatever its size says", () => {
    expect(parseProductSize("1 lb", "WEIGHT")).toEqual({ family: "weight", amount: 16, byWeight: true });
    expect(parseProductSize("2.5 lb", "WEIGHT")).toEqual({ family: "weight", amount: 16, byWeight: true });
    expect(parseProductSize(null, "WEIGHT")).toEqual({ family: "weight", amount: 16, byWeight: true });
  });

  it("is null with no size", () => {
    expect(parseProductSize(null, "UNIT")).toBeNull();
    expect(parseProductSize(null, null)).toBeNull();
  });

  it("reads oz alone as weight: Kroger writes fl oz for volume", () => {
    expect(parseProductSize("32 oz", null)?.family).toBe("weight");
    expect(parseProductSize("32 fl oz", null)?.family).toBe("volume");
  });
});

describe("unit tables", () => {
  it("maps every measure alias to a weight or volume unit", () => {
    for (const [alias, unit] of Object.entries(MEASURE_UNIT_ALIASES)) {
      expect(unit in WEIGHT_UNITS || unit in VOLUME_UNITS, alias).toBe(true);
    }
  });

  it("maps every package alias to a singular that is its own row", () => {
    for (const [alias, unit] of Object.entries(NEED_PACKAGE_UNITS)) {
      expect(NEED_PACKAGE_UNITS[unit], alias).toBe(unit);
    }
  });
});

describe("needAmount", () => {
  const cases: [{ numeric: number; unit: string } | null, Need | null][] = [
    [
      { numeric: 1.5, unit: "lbs" },
      { family: "weight", amount: 24, unit: "lb", quantity: 1.5 },
    ],
    [
      { numeric: 12, unit: "oz" },
      { family: "weight", amount: 12, unit: "oz", quantity: 12 },
    ],
    [
      { numeric: 2, unit: "cups" },
      { family: "volume", amount: 16, unit: "cup", quantity: 2 },
    ],
    [
      { numeric: 1, unit: "gallon" },
      { family: "volume", amount: 128, unit: "gal", quantity: 1 },
    ],
    [
      { numeric: 1, unit: "fl. oz." },
      { family: "volume", amount: 1, unit: "fl oz", quantity: 1 },
    ],
    [
      { numeric: 3, unit: "" },
      { family: "count", amount: 3, unit: "", quantity: 3 },
    ],
    [
      { numeric: 1, unit: "dozen" },
      { family: "count", amount: 12, unit: "", quantity: 12 },
    ],
    [
      { numeric: 2, unit: "large" },
      { family: "count", amount: 2, unit: "", quantity: 2 },
    ],
    [
      { numeric: 2, unit: "bags" },
      { family: "package", amount: 2, unit: "bag", quantity: 2 },
    ],
    [
      { numeric: 1, unit: "bunch" },
      { family: "package", amount: 1, unit: "bunch", quantity: 1 },
    ],
    [
      { numeric: 2, unit: "loaves" },
      { family: "package", amount: 2, unit: "loaf", quantity: 2 },
    ],
    [{ numeric: 3, unit: "cloves" }, null],
    [{ numeric: 2, unit: "slices" }, null],
    [{ numeric: 1, unit: "stalk" }, null],
    [{ numeric: 1, unit: "sleeve" }, null],
    [{ numeric: 0, unit: "lb" }, null],
    [null, null],
  ];
  for (const [quantity, expected] of cases) {
    it(`reads ${JSON.stringify(quantity)}`, () => {
      expect(needAmount(quantity)).toEqual(expected);
    });
  }
});

describe("manualNeed", () => {
  const cases: [string, string | null, Need | null][] = [
    ["2 lbs chicken thighs", null, { family: "weight", amount: 32, unit: "lb", quantity: 2 }],
    ["2lb chicken thighs", null, { family: "weight", amount: 32, unit: "lb", quantity: 2 }],
    ["16oz cream cheese", null, { family: "weight", amount: 16, unit: "oz", quantity: 16 }],
    ["1/2 gallon milk", null, { family: "volume", amount: 64, unit: "gal", quantity: 0.5 }],
    ["1 1/2 lbs ground beef", null, { family: "weight", amount: 24, unit: "lb", quantity: 1.5 }],
    ["3 lemons", null, { family: "count", amount: 3, unit: "", quantity: 3 }],
    ["a lemon", null, { family: "count", amount: 1, unit: "", quantity: 1 }],
    ["a dozen eggs", null, { family: "count", amount: 12, unit: "", quantity: 12 }],
    ["a bag of spinach", null, { family: "package", amount: 1, unit: "bag", quantity: 1 }],
    ["2 cans black beans", null, { family: "package", amount: 2, unit: "can", quantity: 2 }],
    ["Spinach", "1 1/2 lbs", { family: "weight", amount: 24, unit: "lb", quantity: 1.5 }],
    ["3 lemons", "2 bags", { family: "package", amount: 2, unit: "bag", quantity: 2 }],
    ["3 lemons", "get the good kind", { family: "count", amount: 3, unit: "", quantity: 3 }],
    ["Garlic", "3 cloves\nfor the soup", null],
    ["Spinach", "2 bags\nthe baby kind", { family: "package", amount: 2, unit: "bag", quantity: 2 }],
    ["Chicken thighs", null, null],
    ["Chicken thighs", "get the good kind", null],
    ["2% milk", null, null],
    ["7-grain bread", null, null],
    // A number that's part of the name is no amount.
    ["7 grain bread", null, null],
    ["2 percent milk", null, null],
    ["100 calorie packs", null, null],
    ["3 cheese blend", null, null],
    // "N pack" is the product's own size: one 24-pack, not 24 packages.
    ["24 pack water", null, { family: "count", amount: 24, unit: "", quantity: 24 }],
    ["12 pk soda", null, { family: "count", amount: 12, unit: "", quantity: 12 }],
    ["2 packs gum", null, { family: "package", amount: 2, unit: "pack", quantity: 2 }],
    ["a pack of gum", null, { family: "package", amount: 1, unit: "pack", quantity: 1 }],
    ["a couple lemons", null, null],
    ["3 cloves garlic", null, null],
  ];
  for (const [title, notes, expected] of cases) {
    it(`reads ${JSON.stringify(title)} with notes ${JSON.stringify(notes)}`, () => {
      expect(manualNeed(title, notes)).toEqual(expected);
    });
  }
});

describe("packageFit", () => {
  const lb = (pounds: number) => needAmount({ numeric: pounds, unit: "lb" });
  const items = (n: number) => needAmount({ numeric: n, unit: "" });

  it("covers a weight need with whole packages, and says the surplus", () => {
    expect(packageFit(lb(1.5), parseProductSize("1 lb", null))).toEqual({
      packageCount: 2,
      bought: 32,
      surplus: 8,
      surplusShare: 1 / 3,
      ambiguous: false,
      noAmount: false,
      capped: false,
    });
  });

  it("covers a volume need: two half gallons for a gallon, with nothing over", () => {
    const fit = packageFit(needAmount({ numeric: 1, unit: "gal" }), parseProductSize("1/2 gal", null));
    expect(fit).toMatchObject({ packageCount: 2, surplus: 0, surplusShare: 0 });
  });

  it("doesn't buy an extra package for a float's rounding", () => {
    expect(packageFit(lb(1.5), parseProductSize("8 oz", null)).packageCount).toBe(3);
    const need: Need = { family: "weight", amount: 0.1 + 0.2, unit: "oz", quantity: 0.3 };
    expect(packageFit(need, { family: "weight", amount: 0.1, byWeight: false }).packageCount).toBe(3);
  });

  it("covers a count need with a count size", () => {
    expect(packageFit(items(8), parseProductSize("12 ct", null))).toMatchObject({
      packageCount: 1,
      bought: 12,
      surplus: 4,
    });
    expect(packageFit(items(20), parseProductSize("12 ct", null)).packageCount).toBe(2);
  });

  it("meets a need in packages with that many, whatever their size, surplus unknown", () => {
    const bags = needAmount({ numeric: 2, unit: "bags" });
    expect(packageFit(bags, parseProductSize("5 oz", null))).toMatchObject({
      packageCount: 2,
      bought: null,
      surplus: null,
      surplusShare: null,
      ambiguous: false,
    });
    expect(packageFit(bags, null).packageCount).toBe(2);
  });

  it("is ambiguous, one package, when the families don't compare", () => {
    const ambiguous = { packageCount: 1, bought: null, surplus: null, ambiguous: true, noAmount: false };
    expect(packageFit(items(3), parseProductSize("2 lb bag", null))).toMatchObject(ambiguous);
    expect(packageFit(lb(1), parseProductSize("12 ct", null))).toMatchObject(ambiguous);
    expect(packageFit(lb(1), parseProductSize("1 qt", null))).toMatchObject(ambiguous);
    expect(packageFit(lb(1), null)).toMatchObject(ambiguous);
  });

  it("is noAmount, one package, with no need", () => {
    expect(packageFit(null, parseProductSize("1 lb", null))).toMatchObject({
      packageCount: 1,
      noAmount: true,
      ambiguous: false,
      surplus: null,
    });
  });

  it("counts whole pounds of a product sold by weight, and a count need against one is ambiguous", () => {
    const byWeight = parseProductSize("1 lb", "WEIGHT");
    expect(packageFit(lb(1.5), byWeight)).toMatchObject({ packageCount: 2, bought: 32, surplus: 8 });
    expect(packageFit(lb(2), byWeight)).toMatchObject({ packageCount: 2, surplus: 0 });
    expect(packageFit(items(3), byWeight)).toMatchObject({ packageCount: 1, ambiguous: true });
  });

  it(`caps the count at ${CART_PACKAGE_COUNT_MAX}`, () => {
    expect(packageFit(lb(30), parseProductSize("1 lb", null))).toMatchObject({
      packageCount: CART_PACKAGE_COUNT_MAX,
      capped: true,
    });
  });

  it("works out the surplus for a count the user set", () => {
    expect(packageFit(lb(1.5), parseProductSize("1 lb", null), 3)).toMatchObject({
      packageCount: 3,
      bought: 48,
      surplus: 24,
    });
    expect(packageFit(null, null, 4)).toMatchObject({ packageCount: 4, noAmount: true });
    expect(packageFit(null, null, 99).packageCount).toBe(CART_PACKAGE_COUNT_MAX);
  });
});

describe("surplus limits", () => {
  const fit = (surplusShare: number | null) => ({
    packageCount: 1,
    bought: surplusShare === null ? null : 16 * (1 + surplusShare),
    surplus: surplusShare === null ? null : 16 * surplusShare,
    surplusShare,
    ambiguous: false,
    noAmount: false,
    capped: false,
  });

  it("allows more surplus for a pantry item than a perishable one", () => {
    expect(hasSmallSurplus(fit(0.5), false)).toBe(true);
    expect(hasSmallSurplus(fit(0.51), false)).toBe(false);
    expect(hasSmallSurplus(fit(0.25), true)).toBe(true);
    expect(hasSmallSurplus(fit(0.26), true)).toBe(false);
    expect(hasSmallSurplus(fit(null), true)).toBe(true);
  });

  it("never counts a capped fit, which buys less than the need, as a small surplus", () => {
    expect(hasSmallSurplus({ ...fit(-0.2), capped: true }, false)).toBe(false);
  });

  it("calls more than 3 times the need large, or 2 times for a perishable", () => {
    const need: Need = { family: "weight", amount: 16, unit: "lb", quantity: 1 };
    expect(isLargeSurplus(need, fit(2), false)).toBe(false);
    expect(isLargeSurplus(need, fit(2.1), false)).toBe(true);
    expect(isLargeSurplus(need, fit(1), true)).toBe(false);
    expect(isLargeSurplus(need, fit(1.1), true)).toBe(true);
    expect(isLargeSurplus(null, fit(5), true)).toBe(false);
    expect(isLargeSurplus(need, fit(null), true)).toBe(false);
  });

  it("knows which types are perishable", () => {
    expect(isPerishable("milk")).toBe(true);
    expect(isPerishable("chicken")).toBe(true);
    expect(isPerishable("rice")).toBe(false);
    expect(isPerishable(null)).toBe(false);
  });
});

describe("currentPrice and lineCost", () => {
  const price = (overrides: Partial<KrogerPrice>): KrogerPrice => ({
    regular: 4.29,
    promo: null,
    effectiveAt: null,
    expiresAt: null,
    ...overrides,
  });

  it("is the promo when it's below regular and hasn't expired", () => {
    expect(currentPrice(price({ promo: 3.49, expiresAt: "2026-12-20T04:59:59.000Z" }), NOW)).toBe(3.49);
    expect(currentPrice(price({ promo: 3.49 }), NOW)).toBe(3.49);
    expect(currentPrice(price({ promo: 3.49, expiresAt: "not a date" }), NOW)).toBe(3.49);
  });

  it("is the regular price for an expired promo, one not below regular, or none", () => {
    expect(currentPrice(price({ promo: 3.49, expiresAt: "2026-12-15T04:59:59.000Z" }), NOW)).toBe(4.29);
    expect(currentPrice(price({ promo: 4.29 }), NOW)).toBe(4.29);
    expect(currentPrice(price({ promo: 4.5 }), NOW)).toBe(4.29);
    expect(currentPrice(price({}), NOW)).toBe(4.29);
  });

  it("is null for an unpriced product", () => {
    expect(currentPrice(null, NOW)).toBeNull();
  });

  it("costs a line in whole cents", () => {
    expect(lineCost(1.99, 2)).toBe(3.98);
    expect(lineCost(0.1, 3)).toBe(0.3);
    expect(lineCost(4.29, 1)).toBe(4.29);
    expect(lineCost(null, 2)).toBeNull();
  });
});

describe("describeSurplus", () => {
  it("says what's bought for the need, in the need's unit", () => {
    const need = needAmount({ numeric: 1.5, unit: "lbs" });
    expect(describeSurplus(need, packageFit(need, parseProductSize("1 lb", null)))).toBe("Buying 2 lb for 1.5 lb");
    expect(describeSurplus(need, packageFit(need, parseProductSize("1 lb", "WEIGHT")))).toBe("Buying 2 lb for 1.5 lb");
  });

  it("writes counts bare, and cups as cups", () => {
    const eggs = needAmount({ numeric: 8, unit: "" });
    expect(describeSurplus(eggs, packageFit(eggs, parseProductSize("12 ct", null)))).toBe("Buying 12 for 8");
    const cups = needAmount({ numeric: 3, unit: "cups" });
    expect(describeSurplus(cups, packageFit(cups, parseProductSize("1/2 gal", null)))).toBe("Buying 8 cups for 3 cups");
    const cup = needAmount({ numeric: 1, unit: "cup" });
    expect(describeSurplus(cup, packageFit(cup, parseProductSize("16 fl oz", null)))).toBe("Buying 2 cups for 1 cup");
  });

  it("rounds to two places, and says nothing of a surplus that rounds away", () => {
    const need = needAmount({ numeric: 1, unit: "lb" });
    expect(describeSurplus(need, packageFit(need, parseProductSize("454 g", null)))).toBeNull();
    const grams = needAmount({ numeric: 100, unit: "g" });
    expect(describeSurplus(grams, packageFit(grams, parseProductSize("8 oz", null)))).toBe("Buying 226.8 g for 100 g");
  });

  it("is null with nothing over, or nothing known", () => {
    const gallon = needAmount({ numeric: 1, unit: "gal" });
    expect(describeSurplus(gallon, packageFit(gallon, parseProductSize("1/2 gal", null)))).toBeNull();
    const bags = needAmount({ numeric: 2, unit: "bags" });
    expect(describeSurplus(bags, packageFit(bags, parseProductSize("5 oz", null)))).toBeNull();
    const lemons = needAmount({ numeric: 3, unit: "" });
    expect(describeSurplus(lemons, packageFit(lemons, parseProductSize("2 lb", null)))).toBeNull();
    expect(describeSurplus(null, packageFit(null, parseProductSize("2 lb", null)))).toBeNull();
  });
});

describe("the cart modules", () => {
  it("aren't exported from the package index, so the entry chunk doesn't carry them", () => {
    expect("parseProductSize" in shared).toBe(false);
    expect("pickLine" in shared).toBe(false);
    expect("cartRunSchema" in shared).toBe(false);
  });
});
