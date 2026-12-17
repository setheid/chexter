/**
 * Package math for the Kroger cart (Phase 7 T1): what a product's size holds,
 * what a Groceries line needs, how many packages cover it, and what that
 * costs. Pure functions over Kroger's strings and a task's stored amount; the
 * cart builder (T4) feeds them, and picking (`cart-picking.ts`) ranks by them.
 *
 * Amounts are compared in a base unit per family: ounces for weight, fluid
 * ounces for volume, items for a count. A weight is never compared with a
 * volume: a pound of flour isn't a pint.
 *
 * Its own module, imported as `@todo-app/shared/package-math`: only the
 * backend and the lazy cart screen need it.
 */
import type { KrogerPrice } from "./kroger";
import type { ProductTypeKey } from "./product-types";
import { formatNumber, parseTypedQuantity, type SingleAmount } from "./shopping-list";

// ---------------------------------------------------------------------------
// Constants (named, to be tuned after C3)

/** The most packages one line sends, whatever the need: a bigger order is a typo or a party. */
export const CART_PACKAGE_COUNT_MAX = 24;

/**
 * The most surplus, as a share of the need, that still lets price move the
 * pick between sizes: a 2 lb pack for a 1.5 lb need is a third over.
 * Perishable types get less (`SURPLUS_SMALL_SHARE_PERISHABLE`).
 */
export const SURPLUS_SMALL_SHARE = 0.5;
export const SURPLUS_SMALL_SHARE_PERISHABLE = 0.25;

/**
 * Buying more than this many times the need is `largeSurplus`, and the line
 * asks for a look. Perishable types get less (`LARGE_SURPLUS_FACTOR_PERISHABLE`).
 */
export const LARGE_SURPLUS_FACTOR = 3;
export const LARGE_SURPLUS_FACTOR_PERISHABLE = 2;

/** Types that spoil within the week or so a cart is for, so surplus costs more. */
export const PERISHABLE_TYPES: readonly ProductTypeKey[] = [
  "produce",
  "milk",
  "cheese",
  "yogurt",
  "butter",
  "cream",
  "egg",
  "chicken",
  "beef",
  "pork",
  "turkey",
  "seafood",
  "tofu",
  "bread",
];

/**
 * What a cart add's `quantity` means for a product sold by weight: whole
 * pounds of its "1 lb" listing. Assumed until C2 checks it (open question
 * 2). False makes every by-weight pick a `byWeight` review, which Send never
 * sends, even once confirmed (`wouldSend`).
 */
export const BY_WEIGHT_QUANTITY_IS_POUNDS: boolean = true;

/** Slack for float division, so 1.5 ÷ 0.5 is 3 packages and not 4. */
const EPSILON = 1e-9;

// ---------------------------------------------------------------------------
// Unit tables

export type MeasureFamily = "weight" | "volume";
export type SizeFamily = MeasureFamily | "count";

/** Weight units, in ounces each, by their short name. */
export const WEIGHT_UNITS: Readonly<Record<string, number>> = {
  oz: 1,
  lb: 16,
  g: 1 / 28.349523125,
  kg: 1000 / 28.349523125,
};

/** Volume units, in US fluid ounces each, by their short name. */
export const VOLUME_UNITS: Readonly<Record<string, number>> = {
  "fl oz": 1,
  tsp: 1 / 6,
  tbsp: 1 / 2,
  cup: 8,
  pt: 16,
  qt: 32,
  gal: 128,
  ml: 1 / 29.5735295625,
  l: 1000 / 29.5735295625,
};

/**
 * Every way a weight or volume unit is written, lowercase, without periods
 * ("fl. oz." is read as "fl oz"), to its short name. One row per alias.
 * "oz" alone is weight: Kroger writes "fl oz" for volume.
 */
export const MEASURE_UNIT_ALIASES: Readonly<Record<string, string>> = {
  oz: "oz",
  ounce: "oz",
  ounces: "oz",
  lb: "lb",
  lbs: "lb",
  pound: "lb",
  pounds: "lb",
  g: "g",
  gram: "g",
  grams: "g",
  kg: "kg",
  kilogram: "kg",
  kilograms: "kg",
  "fl oz": "fl oz",
  floz: "fl oz",
  "fluid ounce": "fl oz",
  "fluid ounces": "fl oz",
  tsp: "tsp",
  teaspoon: "tsp",
  teaspoons: "tsp",
  tbsp: "tbsp",
  tbs: "tbsp",
  tablespoon: "tbsp",
  tablespoons: "tbsp",
  cup: "cup",
  cups: "cup",
  pt: "pt",
  pint: "pt",
  pints: "pt",
  qt: "qt",
  quart: "qt",
  quarts: "qt",
  gal: "gal",
  gallon: "gal",
  gallons: "gal",
  ml: "ml",
  milliliter: "ml",
  milliliters: "ml",
  millilitre: "ml",
  millilitres: "ml",
  l: "l",
  liter: "l",
  liters: "l",
  litre: "l",
  litres: "l",
};

/** Count units in a product's size ("12 ct", "1 each", "6 pk", "1 dozen"), to how many items each is. One row per alias. */
export const SIZE_COUNT_UNITS: Readonly<Record<string, number>> = {
  ct: 1,
  count: 1,
  each: 1,
  ea: 1,
  pk: 1,
  pack: 1,
  dozen: 12,
};

/**
 * Words a product's size may end with after the amount ("3 lb bag"). They
 * say how it's packed, not how much it holds.
 */
export const SIZE_PACKAGE_WORDS: readonly string[] = [
  "bag",
  "bags",
  "box",
  "boxes",
  "jar",
  "jars",
  "can",
  "cans",
  "bottle",
  "bottles",
  "carton",
  "cartons",
  "container",
  "containers",
  "tub",
  "tubs",
  "pouch",
  "pouches",
  "tray",
  "trays",
  "clamshell",
  "package",
  "pkg",
];

/**
 * Count units in a need, to how many items each is. No unit at all ("3") is a
 * count too. One row per alias.
 */
export const NEED_COUNT_UNITS: Readonly<Record<string, number>> = {
  each: 1,
  ea: 1,
  whole: 1,
  large: 1,
  medium: 1,
  small: 1,
  piece: 1,
  pieces: 1,
  pc: 1,
  pcs: 1,
  ear: 1,
  ears: 1,
  ct: 1,
  count: 1,
  dozen: 12,
};

/**
 * Package units in a need ("2 bags", "1 bunch"), to their singular. A need in
 * packages is met by that many packages, whatever their size. One row per
 * alias.
 */
export const NEED_PACKAGE_UNITS: Readonly<Record<string, string>> = {
  bag: "bag",
  bags: "bag",
  can: "can",
  cans: "can",
  jar: "jar",
  jars: "jar",
  box: "box",
  boxes: "box",
  block: "block",
  blocks: "block",
  bunch: "bunch",
  bunches: "bunch",
  head: "head",
  heads: "head",
  pack: "pack",
  packs: "pack",
  package: "package",
  packages: "package",
  pkg: "pkg",
  pkgs: "pkg",
  bottle: "bottle",
  bottles: "bottle",
  carton: "carton",
  cartons: "carton",
  container: "container",
  containers: "container",
  loaf: "loaf",
  loaves: "loaf",
  tub: "tub",
  tubs: "tub",
};

/**
 * Parts of an item that aren't sold alone ("2 cloves garlic", "3 slices
 * bacon"): no number of packages follows from them, so the need is unknown.
 */
export const NEED_PART_UNITS: readonly string[] = [
  "clove",
  "cloves",
  "slice",
  "slices",
  "stalk",
  "stalks",
  "sprig",
  "sprigs",
  "leaf",
  "leaves",
  "stick",
  "sticks",
  "pinch",
  "pinches",
  "dash",
  "dashes",
  "handful",
  "handfuls",
];

/** Words before an item that give no amount ("a couple lemons", "some basil"). */
const VAGUE_AMOUNTS = ["couple", "few", "some", "several", "bit", "little"];

/**
 * Words after a title's leading number that make the number part of the
 * product's name, not an amount: "7 grain bread", "2 percent milk", "100
 * calorie packs", "3 cheese blend", "2 ply". Such a title has no amount.
 */
export const TITLE_NAME_WORDS: readonly string[] = [
  "grain",
  "grains",
  "percent",
  "calorie",
  "calories",
  "cheese",
  "spice",
  "bean",
  "layer",
  "minute",
  "seed",
  "seeds",
  "ply",
  "alarm",
  "way",
  "hour",
  "in",
  "up",
];

/**
 * Units that, after a title's leading number, give the product's own size
 * rather than how many packages: "24 pack water" and "12 pk soda" are a count
 * of 24 and 12, met by one 24-pack, not 24 packages. "2 packs" stays two
 * packages.
 */
const TITLE_SIZE_UNITS = ["pack", "pk"];

/** A unit as the tables key it: lowercase, periods and runs of space made one space. */
function unitKey(unit: string): string {
  return unit.toLowerCase().replace(/\./g, " ").replace(/\s+/g, " ").trim();
}

function measureUnit(alias: string): { family: MeasureFamily; unit: string; factor: number } | null {
  const unit = Object.hasOwn(MEASURE_UNIT_ALIASES, alias) ? MEASURE_UNIT_ALIASES[alias] : null;
  if (unit === null) return null;
  if (Object.hasOwn(WEIGHT_UNITS, unit)) return { family: "weight", unit, factor: WEIGHT_UNITS[unit] };
  return { family: "volume", unit, factor: VOLUME_UNITS[unit] };
}

// ---------------------------------------------------------------------------
// A product's size

/** What a product's size holds, in its family's base unit. */
export type ProductSize = {
  family: SizeFamily;
  amount: number;
  /** Sold by weight: priced per pound, and `quantity` in a cart add is pounds (`BY_WEIGHT_QUANTITY_IS_POUNDS`). */
  byWeight: boolean;
};

/** A number as sizes and titles write one: "2", "2.5", ".5", "1/2", "1 1/2". */
const NUMBER = String.raw`(\d+ \d+/\d+|\d+/\d+|\d*\.\d+|\d+)`;

function parseNumber(text: string): number {
  const [whole, fraction] = text.includes(" ") ? text.split(" ") : [null, text];
  const value = fraction.includes("/")
    ? Number(fraction.split("/")[0]) / Number(fraction.split("/")[1])
    : Number(fraction);
  return (whole === null ? 0 : Number(whole)) + value;
}

let sizePattern: RegExp | undefined;

/**
 * What a product's size holds, or null when it isn't one amount this knows.
 * - Weight and volume: "16 oz", "2.5 lb", "1/2 gal", "16.9 fl oz", "500 ml",
 *   and a package word after the amount ("3 lb bag").
 * - A count: "12 ct", "1 each", "1 ea", "6 pk", "1 dozen" (12).
 * - `soldBy: "WEIGHT"` is a pound whatever the size says: Phase 5's T1 found
 *   every by-weight product listed as "1 lb", priced per pound.
 */
export function parseProductSize(size: string | null, soldBy: string | null): ProductSize | null {
  if (soldBy?.trim().toUpperCase() === "WEIGHT") return { family: "weight", amount: 16, byWeight: true };
  if (size === null) return null;
  sizePattern ??= new RegExp(
    String.raw`^~?\s*${NUMBER}\s*-?\s*([a-z][a-z. ]*?)\.?(?:\s+(?:${SIZE_PACKAGE_WORDS.join("|")})\.?)?$`,
  );
  const match = size.trim().toLowerCase().replace(/\s+/g, " ").match(sizePattern);
  if (!match) return null;
  const amount = parseNumber(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const key = unitKey(match[2]);
  if (Object.hasOwn(SIZE_COUNT_UNITS, key))
    return { family: "count", amount: amount * SIZE_COUNT_UNITS[key], byWeight: false };
  const measure = measureUnit(key);
  return measure === null ? null : { family: measure.family, amount: amount * measure.factor, byWeight: false };
}

// ---------------------------------------------------------------------------
// What a line needs

/**
 * What a Groceries line needs:
 * - `amount`: in the family's base unit (ounces, fluid ounces, items), or
 *   packages for `package`;
 * - `unit` and `quantity`: the amount as the line wrote it, with the unit's
 *   short name ("lb", "fl oz", "bag"; "" for a count), for describing a
 *   surplus.
 */
export type Need = {
  family: SizeFamily | "package";
  amount: number;
  unit: string;
  quantity: number;
};

/**
 * A stored amount (`TodoShopping.quantity`) as a need: a weight or volume in
 * its base unit, no unit as a count, a package unit as packages. A part that
 * isn't sold alone ("clove"), a unit this doesn't know, or an amount that
 * isn't positive is null: the line asks for a count.
 */
export function needAmount(quantity: Pick<SingleAmount, "numeric" | "unit"> | null): Need | null {
  if (quantity === null || !Number.isFinite(quantity.numeric) || quantity.numeric <= 0) return null;
  const key = unitKey(quantity.unit);
  const amount = quantity.numeric;
  if (key === "") return { family: "count", amount, unit: "", quantity: amount };
  if (Object.hasOwn(NEED_COUNT_UNITS, key)) {
    return {
      family: "count",
      amount: amount * NEED_COUNT_UNITS[key],
      unit: "",
      quantity: amount * NEED_COUNT_UNITS[key],
    };
  }
  if (Object.hasOwn(NEED_PACKAGE_UNITS, key)) {
    return { family: "package", amount, unit: NEED_PACKAGE_UNITS[key], quantity: amount };
  }
  const measure = measureUnit(key);
  if (measure === null) return null;
  return { family: measure.family, amount: amount * measure.factor, unit: measure.unit, quantity: amount };
}

let titleUnitPattern: RegExp | undefined;

/** Every unit word a title may lead with, longest first, so "fl oz" wins over "fl". */
function titleUnits(): RegExp {
  if (titleUnitPattern) return titleUnitPattern;
  const words = [
    ...Object.keys(MEASURE_UNIT_ALIASES),
    ...Object.keys(NEED_COUNT_UNITS),
    ...Object.keys(NEED_PACKAGE_UNITS),
    ...NEED_PART_UNITS,
    ...VAGUE_AMOUNTS,
  ]
    .sort((a, b) => b.length - a.length)
    .map((word) => word.replace(/ /g, String.raw`\.?\s*`));
  titleUnitPattern = new RegExp(String.raw`^(${words.join("|")})\.?(?=\s|$)`);
  return titleUnitPattern;
}

/**
 * The amount a hand-written title leads with ("2 lbs chicken thighs", "3
 * lemons", "a bag of spinach"). A number that's part of the name ("7 grain
 * bread", `TITLE_NAME_WORDS`) is no amount, and "24 pack water" is a count of
 * 24 (`TITLE_SIZE_UNITS`).
 */
function titleNeed(title: string): Need | null {
  const text = title.trim().toLowerCase().replace(/\s+/g, " ");
  // A number with a space or a unit's letter after it: "2%" and "7-grain" aren't amounts.
  const number = text.match(new RegExp(String.raw`^${NUMBER}(?=\s|[a-z])\s*`));
  const article = number ? null : text.match(/^an? /);
  if (!number && !article) return null;
  const amount = number ? parseNumber(number[1]) : 1;
  const rest = text.slice((number ?? article)![0].length);
  const word = rest.match(/^[a-z]+/)?.[0] ?? "";
  if (number && TITLE_NAME_WORDS.includes(word)) return null;
  if (number && TITLE_SIZE_UNITS.includes(word)) return needAmount({ numeric: amount, unit: "" });
  const unit = rest.match(titleUnits());
  if (!unit) return /^[a-z]/.test(rest) ? needAmount({ numeric: amount, unit: "" }) : null;
  const key = unitKey(unit[1]);
  if (VAGUE_AMOUNTS.includes(key)) return null;
  return needAmount({ numeric: amount, unit: key });
}

/**
 * What a task added by hand needs: its notes' amount when they are one
 * (`parseTypedQuantity` of the first line, "1 1/2 lbs"), else the amount its
 * title leads with and a unit this knows ("2 lbs chicken thighs" is 2 lb,
 * "3 lemons" a count of 3, "a bag of spinach" 1 bag), else null.
 */
export function manualNeed(title: string, notes: string | null): Need | null {
  const firstLine = notes?.split("\n")[0] ?? "";
  const typed = parseTypedQuantity(firstLine);
  return (typed && needAmount(typed)) ?? titleNeed(title);
}

// ---------------------------------------------------------------------------
// Fitting packages to a need

/**
 * How a product's packages meet a need:
 * - `packageCount`: how many to send, at least 1 and at most
 *   `CART_PACKAGE_COUNT_MAX` (`capped` when the need wanted more);
 * - `bought`, `surplus`: what they hold and how much over the need, in the
 *   need's base unit; null when that can't be known (a need in packages, or
 *   units that don't compare);
 * - `surplusShare`: the surplus as a share of the need;
 * - `ambiguous`: the need and the size are in families that don't compare
 *   (a count of lemons against a pound bag), so the count is a guess of 1;
 * - `noAmount`: the line's need is unknown, so the count is a guess of 1.
 */
export type PackageFit = {
  packageCount: number;
  bought: number | null;
  surplus: number | null;
  surplusShare: number | null;
  ambiguous: boolean;
  noAmount: boolean;
  capped: boolean;
};

function clampCount(count: number): { packageCount: number; capped: boolean } {
  const whole = Math.max(1, Math.ceil(count - EPSILON));
  return { packageCount: Math.min(whole, CART_PACKAGE_COUNT_MAX), capped: whole > CART_PACKAGE_COUNT_MAX };
}

const UNKNOWN = { bought: null, surplus: null, surplusShare: null } as const;

/**
 * How many of a product's packages meet a need, and the surplus. `count`
 * fixes the number of packages (one the user set) and works out the surplus
 * for it.
 * - Like families: enough packages to cover the need. A by-weight product is
 *   a pound per package, so its count is whole pounds.
 * - A need in packages: that many, whatever their size; surplus unknown.
 * - Families that don't compare, or a size this can't read: `ambiguous`.
 * - No need: `noAmount`.
 */
export function packageFit(need: Need | null, size: ProductSize | null, count?: number): PackageFit {
  const fixed = count === undefined ? null : clampCount(count);
  if (need === null) {
    return { ...(fixed ?? clampCount(1)), ...UNKNOWN, ambiguous: false, noAmount: true };
  }
  if (need.family === "package") {
    return { ...(fixed ?? clampCount(need.amount)), ...UNKNOWN, ambiguous: false, noAmount: false };
  }
  if (size === null || size.family !== need.family) {
    return { ...(fixed ?? clampCount(1)), ...UNKNOWN, ambiguous: true, noAmount: false };
  }
  const { packageCount, capped } = fixed ?? clampCount(need.amount / size.amount);
  const bought = packageCount * size.amount;
  const surplus = bought - need.amount;
  return {
    packageCount,
    bought,
    surplus,
    surplusShare: surplus / need.amount,
    ambiguous: false,
    noAmount: false,
    capped,
  };
}

/** Whether an item of this type counts as perishable (`PERISHABLE_TYPES`). */
export function isPerishable(productTypeKey: string | null): boolean {
  return productTypeKey !== null && (PERISHABLE_TYPES as readonly string[]).includes(productTypeKey);
}

/**
 * Whether a fit's surplus is small enough to let price move the pick; an
 * unknown surplus is. A capped fit, which buys less than the need, isn't.
 */
export function hasSmallSurplus(fit: PackageFit, perishable: boolean): boolean {
  if (fit.capped) return false;
  if (fit.surplusShare === null) return true;
  return fit.surplusShare <= (perishable ? SURPLUS_SMALL_SHARE_PERISHABLE : SURPLUS_SMALL_SHARE) + EPSILON;
}

/** Whether a fit buys more than `LARGE_SURPLUS_FACTOR` times the need. */
export function isLargeSurplus(need: Need | null, fit: PackageFit, perishable: boolean): boolean {
  if (need === null || fit.bought === null) return false;
  const factor = perishable ? LARGE_SURPLUS_FACTOR_PERISHABLE : LARGE_SURPLUS_FACTOR;
  return fit.bought > need.amount * factor + EPSILON;
}

// ---------------------------------------------------------------------------
// Prices

/**
 * What a product costs now: its promo when there is one below the regular
 * price that hasn't expired, else the regular price; null when it's
 * unpriced. Not Phase 5's deal threshold, which only decides what's marked
 * as a deal. An expiry that doesn't parse is taken as no stated end.
 */
export function currentPrice(price: KrogerPrice | null, now: Date): number | null {
  if (price === null) return null;
  return isPromoCurrent(price, now) ? price.promo : price.regular;
}

/** Whether a price's promo is what it costs now (`currentPrice`). */
export function isPromoCurrent(price: KrogerPrice, now: Date): price is KrogerPrice & { promo: number } {
  if (price.promo === null || !(price.promo < price.regular)) return false;
  if (price.expiresAt === null) return true;
  const expires = Date.parse(price.expiresAt);
  return Number.isNaN(expires) || expires >= now.getTime();
}

/** A line's cost: the price times the packages, in whole cents. Null when unpriced. */
export function lineCost(price: number | null, packageCount: number): number | null {
  if (price === null) return null;
  return (Math.round(price * 100) * packageCount) / 100;
}

/** A unit's name beside an amount: "cup" is the only short name that takes a plural. */
function unitName(unit: string, amount: number): string {
  return unit === "cup" && amount !== 1 ? "cups" : unit;
}

/** An amount and its unit, as a surplus note writes them ("1.5 lb", "12"). */
function amountText(amount: number, unit: string): string {
  const rounded = Math.round(amount * 100) / 100;
  return unit === "" ? formatNumber(rounded) : `${formatNumber(rounded)} ${unitName(unit, rounded)}`;
}

/**
 * What a fit buys beyond the need, in the need's unit: "Buying 2 lb for
 * 1.5 lb", "Buying 12 for 8". Null when there's no surplus, it rounds away
 * at two places, or it can't be known.
 */
export function describeSurplus(need: Need | null, fit: PackageFit): string | null {
  if (need === null || need.family === "package" || fit.bought === null || fit.surplus === null) return null;
  if (fit.surplus <= EPSILON) return null;
  const [bought, needed] =
    need.family === "count"
      ? [amountText(fit.bought, ""), amountText(need.amount, "")]
      : [
          amountText(fit.bought / (need.family === "weight" ? WEIGHT_UNITS : VOLUME_UNITS)[need.unit], need.unit),
          amountText(need.quantity, need.unit),
        ];
  // A surplus too small to show ("454 g" for a pound) is no surplus.
  return bought === needed ? null : `Buying ${bought} for ${needed}`;
}
