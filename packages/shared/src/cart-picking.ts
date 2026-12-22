/**
 * Picking a product for each line of a Kroger cart (Phase 7 T1): the
 * cart-builder spec's "Choosing the product", one function per step, so
 * every rule is a table test. The backend (T4) feeds it the products a
 * search found, the product check's verdicts, the item's ratings and
 * purchase history, and the item's rule; the model never picks a product.
 *
 * Only products the user approved are picked automatically. Price can move
 * the pick between approved products and their other sizes, never to a
 * product the user hasn't approved: review offers that one instead.
 *
 * Every UPC comparison goes through `upcKeys`: Kroger's codes are 13 digits
 * without a check digit, and a receipt's may be a PLU or carry one.
 *
 * Its own module, imported as `@todo-app/shared/cart-picking`: only the
 * backend and the lazy cart screen need it.
 */
import { DAY_MS, dayInZone } from "./calendar";
import type {
  CartCandidate,
  CartChosenBy,
  CartLine,
  CartPick,
  CartReviewReason,
  CartSkipReason,
  CartUnavailableReason,
} from "./cart-runs";
import { matchProductToItem, NO_STATED_END_DAYS, productBrand, type DealProduct } from "./deals";
import type { ProductRating } from "./item-settings";
import { KROGER_OWN_BRANDS } from "./items";
import { KROGER_STOCK_LEVELS } from "./kroger-vocabulary";
import {
  BY_WEIGHT_QUANTITY_IS_POUNDS,
  currentPrice,
  describeSurplus,
  hasSmallSurplus,
  isLargeSurplus,
  isPerishable,
  isPromoCurrent,
  lineCost,
  MEASURE_UNIT_ALIASES,
  NEED_PACKAGE_UNITS,
  packageFit,
  parseProductSize,
  SIZE_COUNT_UNITS,
  SIZE_PACKAGE_WORDS,
  type Need,
  type PackageFit,
  type ProductSize,
  type SizeFamily,
} from "./package-math";
import type { EffectiveRule } from "./profile";
import { upcKeys } from "./purchases";
import { SHOW_SAVINGS } from "./recipe-deals";

// ---------------------------------------------------------------------------
// Constants (named, to be tuned after C3)

/** A cheaper option must cost at least this share less per base unit than the default… */
export const CHEAPER_MIN_SHARE = 0.1;
/** …and save at least this many dollars on the line, each priced with its own package count. */
export const CHEAPER_MIN_DOLLARS = 0.5;
/** The most candidates a line keeps. */
export const CART_CANDIDATES_MAX = 8;

const EPSILON = 1e-9;

// ---------------------------------------------------------------------------
// What picking reads

/** A rating on the item's settings (T3's `itemSettings.products`), as picking reads it. */
export type RatingLike = ProductRating;

/** A product in the item's purchase history (`purchaseItems.products`), as picking reads it. */
export type HistoryLike = { upc: string | null; brand: string | null; count: number };

/**
 * What picking knows about the line's item, besides the products. No clock:
 * a candidate keeps the price its build worked out, so `repickLine` doesn't
 * move it when a promo ends; T4 searches again once prices are stale.
 */
export type PickContext = {
  itemKey: string;
  /** The item's type: the user's own for it, else `productTypeKeyFor`. Decides what's perishable. */
  itemTypeKey: string | null;
  need: Need | null;
  ratings: readonly RatingLike[];
  history: readonly HistoryLike[];
  rule: EffectiveRule;
  /**
   * Picks only approved products and their sizes: for a line the user
   * searched in their own words (T4), whose results the matcher didn't
   * vouch for. `repickLine` sets it for any line with a `searchTerm`.
   */
  approvedOnly?: boolean;
};

export type PickLineInput = PickContext & {
  /** For prices: a promo counts until it expires. */
  now: Date;
  /** What the line's searches found, as `toDealProduct` gives them. A product may come twice. */
  products: readonly DealProduct[];
  /** Whether the product check said the product is the item, for an `ambiguous` match. */
  sameItem: (productId: string) => boolean;
  /** The store's IANA zone, for a promo's last day; null leaves it out. */
  timezone: string | null;
  showSavings?: boolean;
  /**
   * `waived`: every product counts as relevant, for a search in the user's
   * own words (T4), who named what they want. Eligibility still applies.
   * `matcher` by default.
   */
  relevance?: "matcher" | "waived";
};

/** A line as `pickLine` works it out. `defaultUpc` is the pick; null with none. */
export type LinePick = {
  status: "matched" | "needsReview";
  reviewReason: CartReviewReason | null;
  candidates: CartCandidate[];
  defaultUpc: string | null;
  pick: CartPick | null;
  offer: { upc: string; savingPerLine: number } | null;
  rate: { upc: string; brand: string | null; description: string | null } | null;
  packageCount: number;
  surplusNote: string | null;
};

// ---------------------------------------------------------------------------
// Product lines: one product in its several sizes

/**
 * Words `productLineKey` removes: sizes and package words, which tell two
 * sizes of one product apart and nothing else. Its own list, not what
 * `deals.ts` strips from a name: that list holds cut words (bone-in,
 * boneless, skin-on, on the vine, crown) and drops a trailing ratio or
 * percent, and each of those makes a different product.
 * - `units`: a unit after a number ("16 oz", "1/2 gal", "12 ct").
 * - `sizes`: a size with no number ("Half Gallon", "Dozen").
 * - `packages`: package words, and phrases that name a bigger package.
 */
export const PRODUCT_LINE_SIZE_WORDS = {
  units: [...Object.keys(MEASURE_UNIT_ALIASES), ...Object.keys(SIZE_COUNT_UNITS)],
  sizes: ["half gallon", "half-gallon", "gallon", "gallons", "quart", "quarts", "pint", "pints", "dozen"],
  packages: [
    ...new Set([
      ...SIZE_PACKAGE_WORDS,
      ...Object.keys(NEED_PACKAGE_UNITS),
      "family pack",
      "value pack",
      "family size",
      "party size",
      "jumbo pack",
    ]),
  ],
} as const;

let lineKeyPatterns: { sized: RegExp; words: RegExp } | undefined;

function linePatterns() {
  if (lineKeyPatterns) return lineKeyPatterns;
  const alternation = (words: readonly string[]) =>
    [...words]
      .sort((a, b) => b.length - a.length)
      .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, String.raw`\.?\s*`))
      .join("|");
  const number = String.raw`(?:\d+\s+\d+/\d+|\d+/\d+|\d*\.\d+|\d+)`;
  lineKeyPatterns = {
    sized: new RegExp(
      String.raw`(^|\s)${number}\s*-?\s*(?:${alternation(PRODUCT_LINE_SIZE_WORDS.units)})\.?(?=\s|$|[,;)])`,
      "gu",
    ),
    words: new RegExp(
      String.raw`(^|\s)(?:${alternation([...PRODUCT_LINE_SIZE_WORDS.sizes, ...PRODUCT_LINE_SIZE_WORDS.packages])})\.?(?=\s|$|[,;)])`,
      "gu",
    ),
  };
  return lineKeyPatterns;
}

/**
 * Which product line a product belongs to: its brand (`productBrand`,
 * lowercased) and its description folded, with the brand it leads with,
 * sizes and package words removed (`PRODUCT_LINE_SIZE_WORDS`). Every other
 * word and number is kept. "Kroger® 2% Reduced Fat Milk" in a gallon and in
 * a half gallon share a key; chocolate milk, 1% milk, 93/7 beside 85/15
 * turkey, and boneless beside bone-in thighs don't.
 */
export function productLineKey(product: { brand: string | null; description: string }): string {
  const brand = productBrand(product)?.toLowerCase().replace(/[®™©]/g, "").replace(/\s+/g, " ").trim() ?? "";
  let text = product.description.normalize("NFKC").toLowerCase().replace(/[®™©]/g, " ").replace(/\s+/g, " ").trim();
  if (brand && text.startsWith(`${brand} `)) text = text.slice(brand.length + 1);
  const { sized, words } = linePatterns();
  text = text.replace(sized, "$1 ").replace(words, "$1 ");
  const folded = text
    .replace(/[^\p{L}\p{N}%/.'-]+/gu, " ")
    .split(" ")
    .map((word) => word.replace(/^[.'-]+|[.'-]+$/g, ""))
    .filter(Boolean)
    .join(" ");
  return `${brand}|${folded}`;
}

// ---------------------------------------------------------------------------
// Indexes over the user's data

type Indexes = {
  ratingByKey: Map<string, RatingLike>;
  approvedLines: Set<string>;
  boughtByKey: Map<string, number>;
  historyBrands: Set<string>;
};

function firstMatch<T>(index: ReadonlyMap<string, T>, upc: string): T | undefined {
  for (const key of upcKeys(upc)) {
    const found = index.get(key);
    if (found !== undefined) return found;
  }
  return undefined;
}

function buildIndexes(context: PickContext): Indexes {
  const ratingByKey = new Map<string, RatingLike>();
  // Newest last, so it wins a key two ratings share.
  for (const rating of [...context.ratings].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))) {
    for (const key of upcKeys(rating.upc)) ratingByKey.set(key, rating);
  }
  const approvedLines = new Set(
    context.ratings
      .filter((rating) => rating.status === "approved" && rating.description !== null)
      .map((rating) => productLineKey({ brand: rating.brand, description: rating.description! })),
  );
  const boughtByKey = new Map<string, number>();
  const historyBrands = new Set<string>();
  for (const product of context.history) {
    if (product.brand) historyBrands.add(product.brand.trim().toLowerCase());
    if (!product.upc) continue;
    for (const key of upcKeys(product.upc)) boughtByKey.set(key, (boughtByKey.get(key) ?? 0) + product.count);
  }
  return { ratingByKey, approvedLines, boughtByKey, historyBrands };
}

// ---------------------------------------------------------------------------
// Steps 1–2: relevant, then eligible

/**
 * Step 1, relevance: the user's word first, then the matcher's.
 * - a product rated for the item (any status), or a size of an approved one;
 * - a product whose UPC is in the item's history;
 * - else `matchProductToItem` `exact` or `close`, or `ambiguous` with the
 *   product check's yes.
 */
function isRelevant(
  product: DealProduct,
  {
    itemKey,
    itemTypeKey,
    sameItem,
    indexes,
    relevance,
  }: Pick<PickLineInput, "itemKey" | "itemTypeKey" | "sameItem" | "relevance"> & {
    indexes: Indexes;
  },
): boolean {
  if (relevance === "waived") return true;
  if (firstMatch(indexes.ratingByKey, product.upc) !== undefined) return true;
  if (indexes.approvedLines.has(productLineKey(product))) return true;
  if (firstMatch(indexes.boughtByKey, product.upc) !== undefined) return true;
  const match = matchProductToItem(itemKey, product, itemTypeKey);
  return match === "exact" || match === "close" || (match === "ambiguous" && sameItem(product.productId));
}

/** Why a product can't be bought at the store, before any rule: out of stock, no pickup, or no price. */
function stockReason(product: DealProduct, price: number | null): CartUnavailableReason | null {
  if (product.stockLevel === KROGER_STOCK_LEVELS.out) return "outOfStock";
  if (product.fulfillment?.curbside !== true) return "noPickup";
  if (price === null) return "unpriced";
  return null;
}

const STOCK_REASONS: readonly string[] = ["outOfStock", "noPickup", "unpriced"];

/** A product as a candidate, with Kroger's strings unchanged, before the user's data is applied. */
function baseCandidate(
  product: DealProduct,
  { now, timezone, showSavings }: { now: Date; timezone: string | null; showSavings: boolean },
): CartCandidate {
  const price = currentPrice(product.price, now);
  const promoCurrent = product.price !== null && isPromoCurrent(product.price, now);
  const expires = promoCurrent && product.price?.expiresAt ? Date.parse(product.price.expiresAt) : Number.NaN;
  const statedEnd = !Number.isNaN(expires) && expires - now.getTime() <= NO_STATED_END_DAYS * DAY_MS;
  return {
    productId: product.productId,
    upc: product.upc,
    brand: product.brand,
    description: product.description,
    size: product.size,
    soldBy: product.soldBy,
    byWeight: parseProductSize(product.size, product.soldBy)?.byWeight ?? false,
    price,
    promoPrice: promoCurrent ? product.price!.promo : null,
    regularPrice: product.price === null || (promoCurrent && !showSavings) ? null : product.price.regular,
    promoEndsDay: statedEnd && timezone !== null ? dayInZone(product.price!.expiresAt!, timezone) : null,
    stockLevel: product.stockLevel,
    tags: [...product.tags],
    approval: null,
    bought: false,
    avoided: false,
    eligible: false,
    unavailableReason: stockReason(product, price),
    packageCount: 1,
    lineCost: null,
  };
}

// ---------------------------------------------------------------------------
// Steps 2–4: the user's data on each candidate

/** A candidate with what picking ranks it by. */
type Option = {
  candidate: CartCandidate;
  size: ProductSize | null;
  fit: PackageFit;
  unitCost: number | null;
  boughtCount: number;
  historyBrand: boolean;
  preferScore: number;
  tierMatch: boolean;
};

function sameBrand(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * Step 3, a candidate's approval: its own rating; else `sizeApproved` when
 * it shares a `productLineKey` with an approved product; else none.
 */
function approvalOf(candidate: CartCandidate, indexes: Indexes): CartCandidate["approval"] {
  const own = firstMatch(indexes.ratingByKey, candidate.upc);
  if (own !== undefined) return own.status;
  return indexes.approvedLines.has(productLineKey(candidate)) ? "sizeApproved" : null;
}

/** Whether the item's rule avoids a candidate: its brand (`productBrand`, case aside) or one of its tags. */
function isAvoided(candidate: CartCandidate, rule: EffectiveRule): boolean {
  const brand = productBrand(candidate);
  if (brand !== null && rule.avoidBrands.some((avoided) => sameBrand(avoided, brand))) return true;
  return rule.avoidTags.some((tag) => candidate.tags.includes(tag));
}

/** Whether a candidate is of the quality tier the rule asks for; false with no tier. */
function matchesTier(candidate: CartCandidate, rule: EffectiveRule): boolean {
  if (rule.qualityTier === null) return false;
  if (rule.qualityTier === "organic") return candidate.tags.includes("organic");
  const brand = productBrand(candidate);
  if (brand === null) return false;
  const own = KROGER_OWN_BRANDS.some((ownBrand) => sameBrand(ownBrand, brand));
  return rule.qualityTier === "storeBrand" ? own : !own;
}

/**
 * Applies the user's data to a candidate (steps 2–4): its approval, whether
 * it's in the history or avoided, whether it's eligible (a stock reason
 * stays; the rule's required tags are checked again), and its fit and cost
 * for the need. Run again on every change, so a rating moves the pick.
 */
function annotate(base: CartCandidate, context: PickContext, indexes: Indexes): Option {
  const stock = base.unavailableReason !== null && STOCK_REASONS.includes(base.unavailableReason);
  const ruleMet = context.rule.require.every((tag) => base.tags.includes(tag));
  const unavailableReason = stock ? base.unavailableReason : ruleMet ? null : "ruleUnmet";
  const size = parseProductSize(base.size, base.soldBy);
  const fit = packageFit(context.need, size);
  const boughtCount = firstMatch(indexes.boughtByKey, base.upc) ?? 0;
  const brand = productBrand(base);
  const candidate: CartCandidate = {
    ...base,
    approval: approvalOf(base, indexes),
    bought: boughtCount > 0,
    avoided: isAvoided(base, context.rule),
    eligible: unavailableReason === null,
    unavailableReason,
    packageCount: fit.packageCount,
    lineCost: lineCost(base.price, fit.packageCount),
  };
  return {
    candidate,
    size,
    fit,
    unitCost: base.price !== null && size !== null ? base.price / size.amount : null,
    boughtCount,
    historyBrand: brand !== null && indexes.historyBrands.has(brand.trim().toLowerCase()),
    preferScore:
      context.rule.preferTags.filter((tag) => base.tags.includes(tag)).length +
      (brand !== null && context.rule.preferBrands.some((preferred) => sameBrand(preferred, brand)) ? 1 : 0),
    tierMatch: matchesTier(base, context.rule),
  };
}

// ---------------------------------------------------------------------------
// Steps 5–11: choosing

const isApproved = (option: Option) =>
  option.candidate.approval === "approved" || option.candidate.approval === "sizeApproved";

function compareUpc(a: Option, b: Option): number {
  return a.candidate.upc < b.candidate.upc ? -1 : a.candidate.upc > b.candidate.upc ? 1 : 0;
}

/**
 * The size family in which costs per base unit compare: the need's, when
 * it's a weight, volume or count; with a need in packages or none, the one
 * family every option shares; else none, and only line costs compare.
 * Dollars an ounce never compete with dollars an item.
 */
function costFamily(need: Need | null, options: readonly Option[]): SizeFamily | null {
  if (need !== null && need.family !== "package") return need.family;
  const families = new Set(options.map((option) => option.size?.family ?? null));
  return families.size === 1 ? [...families][0] : null;
}

/** An option's cost per base unit, when it's in the family costs compare in; else null. */
function unitCostIn(option: Option, family: SizeFamily | null): number | null {
  return family !== null && option.size?.family === family ? option.unitCost : null;
}

/**
 * By cost per base unit in `family` (`costFamily`), then line cost; an
 * option with no cost per unit in that family after those with one.
 */
function compareCost(a: Option, b: Option, family: SizeFamily | null): number {
  const aUnit = unitCostIn(a, family);
  const bUnit = unitCostIn(b, family);
  if (aUnit !== null && bUnit !== null && Math.abs(aUnit - bUnit) > EPSILON) return aUnit - bUnit;
  if ((aUnit === null) !== (bUnit === null)) return aUnit === null ? 1 : -1;
  const aCost = a.candidate.lineCost ?? Number.POSITIVE_INFINITY;
  const bCost = b.candidate.lineCost ?? Number.POSITIVE_INFINITY;
  return aCost === bCost ? 0 : aCost - bCost;
}

/** How far a fit is from the need, as a share: its surplus, or for a capped fit its shortfall. */
const distance = (fit: PackageFit) => Math.abs(fit.surplusShare ?? 0);

/**
 * Steps 5 and 6: options whose units compare with the need come before
 * those that don't (`ambiguous`), and options that cover the need before
 * those capped short of it. Of those, keep the ones with a small surplus (or,
 * with none, those nearest the need), then take the lowest cost per base unit
 * at current prices. Ties go to the most bought, then fewer packages, then
 * UPC. So two half gallons on sale can beat the usual gallon, and a bag of
 * lemons by the pound never beats lemons by the each for "3 lemons".
 */
function cheapestFit(options: readonly Option[], perishable: boolean, need: Need | null): Option | null {
  if (options.length === 0) return null;
  const preferred = (pool: Option[], keep: (option: Option) => boolean) => {
    const kept = pool.filter(keep);
    return kept.length > 0 ? kept : pool;
  };
  let pool = preferred([...options], (option) => !option.fit.ambiguous);
  pool = preferred(pool, (option) => !option.fit.capped);
  const small = pool.filter((option) => hasSmallSurplus(option.fit, perishable));
  if (small.length > 0) pool = small;
  else {
    const least = Math.min(...pool.map((option) => distance(option.fit)));
    pool = pool.filter((option) => distance(option.fit) <= least + EPSILON);
  }
  const family = costFamily(need, pool);
  return pool.sort(
    (a, b) =>
      compareCost(a, b, family) ||
      b.boughtCount - a.boughtCount ||
      a.fit.packageCount - b.fit.packageCount ||
      compareUpc(a, b),
  )[0];
}

/**
 * Step 7, new for you: the best by the rule's prefer tags and brands, then
 * the quality tier, then units that compare with the need, then covering
 * it, then a small surplus, then cost per base unit, then the nearest the
 * need.
 */
function bestNew(options: readonly Option[], perishable: boolean, need: Need | null): Option | null {
  if (options.length === 0) return null;
  const family = costFamily(need, options);
  return [...options].sort(
    (a, b) =>
      b.preferScore - a.preferScore ||
      Number(b.tierMatch) - Number(a.tierMatch) ||
      Number(a.fit.ambiguous) - Number(b.fit.ambiguous) ||
      Number(a.fit.capped) - Number(b.fit.capped) ||
      Number(hasSmallSurplus(b.fit, perishable)) - Number(hasSmallSurplus(a.fit, perishable)) ||
      compareCost(a, b, family) ||
      distance(a.fit) - distance(b.fit) ||
      compareUpc(a, b),
  )[0];
}

const cents = (dollars: number) => Math.round(dollars * 100);

/**
 * Step 8, the cheaper option: an eligible product that is neither approved,
 * size-approved, tried, rejected nor avoided, whose units compare with the
 * need's, and whose size is in the default's family. It must cost at least
 * `CHEAPER_MIN_SHARE` less per base unit and save at least
 * `CHEAPER_MIN_DOLLARS` on the line, each priced with its own package count;
 * where a size can't be read, the share applies to the line's cost. A default
 * whose units don't compare with the need, or capped short of it, gets no
 * offer: its line cost isn't for the need. The biggest saving is offered.
 */
function cheaperOption(options: readonly Option[], chosen: Option): LinePick["offer"] {
  const chosenCost = chosen.candidate.lineCost;
  if (chosenCost === null || chosen.fit.ambiguous || chosen.fit.capped) return null;
  const offers = options.flatMap((option) => {
    const { candidate } = option;
    if (option === chosen || !candidate.eligible || candidate.avoided || candidate.approval !== null) return [];
    if (option.fit.ambiguous || option.fit.capped || candidate.lineCost === null) return [];
    if (option.size !== null && chosen.size !== null && option.size.family !== chosen.size.family) return [];
    const saving = cents(chosenCost) - cents(candidate.lineCost);
    if (saving < cents(CHEAPER_MIN_DOLLARS)) return [];
    const perUnit =
      option.unitCost !== null && chosen.unitCost !== null
        ? option.unitCost <= chosen.unitCost * (1 - CHEAPER_MIN_SHARE) + EPSILON
        : cents(candidate.lineCost) <= cents(chosenCost * (1 - CHEAPER_MIN_SHARE));
    return perUnit ? [{ option, saving }] : [];
  });
  const family = chosen.size?.family ?? null;
  offers.sort(
    (a, b) => b.saving - a.saving || compareCost(a.option, b.option, family) || compareUpc(a.option, b.option),
  );
  return offers.length === 0 ? null : { upc: offers[0].option.candidate.upc, savingPerLine: offers[0].saving / 100 };
}

/** Step 9, the product to rate: the item's most recently updated `tried` rating, with its stored words. */
function productToRate(ratings: readonly RatingLike[]): LinePick["rate"] {
  const tried = ratings
    .filter((rating) => rating.status === "tried")
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
  return tried ? { upc: tried.upc, brand: tried.brand, description: tried.description } : null;
}

/**
 * Step 10, why nothing was picked: nothing relevant (`noMatch`); nothing in
 * stock with pickup and a price (`unavailable`); nothing with the rule's
 * required tags (`ruleUnmet`); on a line that picks only approved products
 * (`approvedOnly`), products the user may choose but hasn't approved
 * (`chooseOne`); else everything eligible is avoided, rejected or tried
 * (`onlyAvoided`).
 */
function noPickReason(options: readonly Option[], context: Pick<PickContext, "approvedOnly">): CartReviewReason {
  if (options.length === 0) return "noMatch";
  const unblocked = options.filter((option) => !STOCK_REASONS.includes(option.candidate.unavailableReason ?? ""));
  if (unblocked.length === 0) return "unavailable";
  if (!unblocked.some((option) => option.candidate.eligible)) return "ruleUnmet";
  if (context.approvedOnly && unblocked.some((option) => option.candidate.eligible && isChoosable(option.candidate))) {
    return "chooseOne";
  }
  return "onlyAvoided";
}

/**
 * Step 11, why a pick needs a look: by weight while that's unconfirmed,
 * then `noAmount`, `ambiguousUnits`, `capped` (the need takes more than
 * `CART_PACKAGE_COUNT_MAX` packages, so the line buys less), `largeSurplus`.
 * One reason per line; the pick is kept.
 */
function pickedReason(option: Option, fit: PackageFit, context: PickContext): CartReviewReason | null {
  if (option.size?.byWeight && !BY_WEIGHT_QUANTITY_IS_POUNDS) return "byWeight";
  if (fit.noAmount) return "noAmount";
  if (fit.ambiguous) return "ambiguousUnits";
  if (fit.capped) return "capped";
  if (isLargeSurplus(context.need, fit, isPerishable(context.itemTypeKey))) return "largeSurplus";
  return null;
}

type Choice = {
  chosen: Option | null;
  pick: CartPick | null;
  offer: LinePick["offer"];
  rate: LinePick["rate"];
};

/** Steps 4–9 over annotated options. */
function choose(options: readonly Option[], context: PickContext): Choice {
  const perishable = isPerishable(context.itemTypeKey);
  // Step 4: tried, rejected, unrated and avoided products are never auto-picked.
  const pickable = options.filter((option) => option.candidate.eligible && !option.candidate.avoided);
  const unrated = pickable.filter((option) => option.candidate.approval === null);
  const approved: [CartPick, () => Option | null] = [
    "approved",
    () => cheapestFit(pickable.filter(isApproved), perishable, context.need),
  ];
  // A line the user searched picks only what they approved: the rest are theirs to choose.
  const steps: [CartPick, () => Option | null][] = context.approvedOnly
    ? [approved]
    : [
        approved,
        [
          "confirmBrand",
          () =>
            cheapestFit(
              unrated.filter((option) => option.candidate.bought || option.historyBrand),
              perishable,
              context.need,
            ),
        ],
        ["newForYou", () => bestNew(unrated, perishable, context.need)],
      ];
  let chosen: Option | null = null;
  let pick: CartPick | null = null;
  for (const [stepPick, step] of steps) {
    chosen = step();
    if (chosen !== null) {
      pick = stepPick;
      break;
    }
  }
  return {
    chosen,
    pick,
    offer: chosen === null ? null : cheaperOption(options, chosen),
    rate: productToRate(context.ratings),
  };
}

// ---------------------------------------------------------------------------
// Step 12: candidates

/** Ineligible candidates, the nearest to eligible first, so the line's reason survives the cap. */
const UNAVAILABLE_ORDER: readonly string[] = ["ruleUnmet", "unpriced", "noPickup", "outOfStock"];

function standing(option: Option): number {
  if (!option.candidate.eligible) return 2;
  return isApproved(option) ? 0 : 1;
}

/**
 * Step 12, at most `CART_CANDIDATES_MAX` candidates: the given ones first
 * (the default, the offer, the product to rate, the user's choice), then
 * other approved and size-approved products, other eligible products by
 * cost, and relevant products that aren't eligible, each with its reason.
 */
function orderCandidates(
  options: readonly Option[],
  first: readonly (Option | undefined | null)[],
  need: Need | null,
): Option[] {
  const leading = [...new Set(first.filter((option): option is Option => !!option))];
  const rest = options.filter((option) => !leading.includes(option));
  const family = costFamily(need, rest);
  rest.sort(
    (a, b) =>
      standing(a) - standing(b) ||
      UNAVAILABLE_ORDER.indexOf(a.candidate.unavailableReason ?? "") -
        UNAVAILABLE_ORDER.indexOf(b.candidate.unavailableReason ?? "") ||
      compareCost(a, b, family) ||
      compareUpc(a, b),
  );
  return [...leading, ...rest].slice(0, CART_CANDIDATES_MAX);
}

function findOption(options: readonly Option[], upc: string | null | undefined): Option | undefined {
  if (!upc) return undefined;
  const keys = new Set(upcKeys(upc));
  return options.find((option) => upcKeys(option.candidate.upc).some((key) => keys.has(key)));
}

// ---------------------------------------------------------------------------
// A line

/** Products once each: a product can come back from two searches. */
function uniqueProducts(products: readonly DealProduct[]): DealProduct[] {
  const seen = new Set<string>();
  return products.filter((product) => {
    const keys = upcKeys(product.upc);
    const id = keys[0] ?? `id:${product.productId}`;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/**
 * Picks a line's product from what its searches found (the spec's
 * "Choosing the product", steps 1–12): what's relevant, what's eligible,
 * the default pick, the cheaper option, the product to rate, why the line
 * needs a look, and its candidates.
 */
export function pickLine(input: PickLineInput): LinePick {
  const indexes = buildIndexes(input);
  const base = { now: input.now, timezone: input.timezone, showSavings: input.showSavings ?? SHOW_SAVINGS };
  const options = uniqueProducts(input.products)
    .filter((product) => isRelevant(product, { ...input, indexes }))
    .map((product) => annotate(baseCandidate(product, base), input, indexes));
  const choice = choose(options, input);
  const { chosen } = choice;
  const reviewReason = chosen === null ? noPickReason(options, input) : pickedReason(chosen, chosen.fit, input);
  return {
    status: reviewReason === null ? "matched" : "needsReview",
    reviewReason,
    candidates: orderCandidates(
      options,
      [chosen, findOption(options, choice.offer?.upc), findOption(options, choice.rate?.upc)],
      input.need,
    ).map((option) => option.candidate),
    defaultUpc: chosen?.candidate.upc ?? null,
    pick: choice.pick,
    offer: choice.offer,
    rate: choice.rate,
    packageCount: chosen?.fit.packageCount ?? 1,
    surplusNote: chosen === null ? null : describeSurplus(input.need, chosen.fit),
  };
}

/** What a line is about, from its task: everything `pickLine` doesn't work out. */
export type LineBasis = Pick<CartLine, "id" | "todoId" | "title" | "itemKey" | "need" | "needText" | "taskActive"> & {
  searchTerm?: string | null;
};

/** A new line from its task and its pick: the default chosen, nothing reviewed, not sent. */
export function lineFromPick(basis: LineBasis, pick: LinePick): CartLine {
  return {
    id: basis.id,
    todoId: basis.todoId,
    title: basis.title,
    itemKey: basis.itemKey,
    need: basis.need,
    needText: basis.needText,
    status: pick.status,
    reviewReason: pick.reviewReason,
    reviewed: false,
    skipReason: null,
    pick: pick.pick,
    chosenBy: pick.defaultUpc === null ? null : "default",
    selectedUpc: pick.defaultUpc,
    offer: pick.offer,
    rate: pick.rate,
    packageCount: pick.packageCount,
    countSetByUser: false,
    surplusNote: pick.surplusNote,
    searchTerm: basis.searchTerm ?? null,
    candidates: pick.candidates,
    selected: null,
    sendResult: null,
    rejectCode: null,
    taskActive: basis.taskActive,
  };
}

/**
 * A change to a line, from review:
 * - `refresh`: work it out again, after a rating (the context carries the
 *   new ratings) or a change to the rule;
 * - `choose`: send this candidate (a swap, the offer, or a search result);
 * - `count`: send this many packages;
 * - `confirm`: the review reason is fine; `keepUsual`: keep the default and
 *   answer the offer;
 * - `skip` and `unskip`;
 * - `search`: a search, picked by `pickLine`, replaces the candidates. With
 *   the user's own `term`, the line keeps it, and picks only approved
 *   products from then on (`approvedOnly`); with null (the item's own term
 *   searched again, T4), it keeps none.
 */
export type LineChange =
  | { kind: "refresh" }
  | { kind: "rate"; upc: string; rating: "up" | "down" }
  | { kind: "choose"; upc: string }
  | { kind: "count"; packageCount: number }
  | { kind: "confirm" }
  | { kind: "keepUsual" }
  | { kind: "skip"; reason: CartSkipReason }
  | { kind: "unskip" }
  | { kind: "search"; term: string | null; result: LinePick };

/** A line's candidate with this UPC (by `upcKeys`), or undefined: T4 refuses a choice that isn't one. */
export function findCandidate(line: Pick<CartLine, "candidates">, upc: string): CartCandidate | undefined {
  const keys = new Set(upcKeys(upc));
  return line.candidates.find((candidate) => upcKeys(candidate.upc).some((key) => keys.has(key)));
}

/**
 * Whether the user may choose a candidate: it can be sent (in stock, with
 * pickup and a price). T4 refuses any other choice, as `repickLine` ignores
 * it. A product missing a tag the rule requires can be chosen: that's how a
 * user buys the item when nothing has the label. So can one the user turned
 * down or a rule avoids, for this cart only (review's **Pick this time**,
 * T6): the rating and the rule stay, so no later build picks it.
 */
export function isSendable(candidate: Pick<CartCandidate, "unavailableReason">): boolean {
  return !STOCK_REASONS.includes(candidate.unavailableReason ?? "");
}

/**
 * Whether a candidate is one picked as usual: it can be sent, and it isn't
 * rejected or avoided. The picker picks only these, and review's Swap lists
 * them first; the user may still choose any sendable one (`isSendable`).
 */
export function isChoosable(candidate: Pick<CartCandidate, "unavailableReason" | "approval" | "avoided">): boolean {
  return isSendable(candidate) && candidate.approval !== "rejected" && !candidate.avoided;
}

/** Whether two candidates hold the same amount (`parseProductSize`), so a count set for one fits the other. */
function sameSize(a: CartCandidate | undefined, b: CartCandidate | undefined): boolean {
  if (a === undefined || b === undefined) return false;
  const sizeA = parseProductSize(a.size, a.soldBy);
  const sizeB = parseProductSize(b.size, b.soldBy);
  if (sizeA === null || sizeB === null) return sizeA === sizeB && a.size === b.size;
  return (
    sizeA.family === sizeB.family &&
    sizeA.byWeight === sizeB.byWeight &&
    Math.abs(sizeA.amount - sizeB.amount) < EPSILON
  );
}

/**
 * A line worked out again after a change (`LineChange`), from its stored
 * candidates and the item's data now.
 * - A product the user chose stays chosen while it can be sent
 *   (`isSendable`), even one rejected or avoided (Pick this time, T6): the
 *   user's own choice stands until the user changes it. A thumbs down on it
 *   (`rate`) drops it, and `keepUsual` drops it on purpose. Otherwise the
 *   default is chosen, and a line whose product moved that way, not by the
 *   user, is no longer reviewed.
 * - `rate` is a `refresh` after a rating, with the new ratings in the
 *   context: the line is worked out again, dropping the user's choice only
 *   when the thumbs down was on it.
 * - A choice the user may not make, judged by the item's data now, not the
 *   stored candidate, returns the line itself (the same object, unchanged).
 * - A count the user set stays while the product's size does; a product of
 *   another size gets its own count.
 * - A `choose` or `keepUsual` whose product still needs a look
 *   (`largeSurplus` and the like) isn't reviewed until the user confirms it,
 *   unless the line already had that product and had been reviewed.
 * - The offer is a question about the default: once the user's own choice
 *   stands, the line has none. `keepUsual` on a line that still needs a look
 *   answers it too: the line isn't reviewed, so the offer goes, and isn't
 *   asked again while the line keeps that product (a search or a rebuild
 *   works it out anew).
 * - `notSearched` stays until a search: no other change brings candidates.
 */
export function repickLine(line: CartLine, change: LineChange, context: PickContext): CartLine {
  const next: CartLine = { ...line };
  const indexes = buildIndexes(context);
  let candidates = line.candidates;
  switch (change.kind) {
    case "search":
      candidates = change.result.candidates;
      next.searchTerm = change.term;
      break;
    case "skip":
      next.skipReason = change.reason;
      break;
    case "unskip":
      next.skipReason = null;
      break;
    case "confirm":
      next.reviewed = true;
      break;
    case "keepUsual":
      next.reviewed = true;
      next.chosenBy = line.selectedUpc === null ? null : "default";
      break;
    case "count":
      next.packageCount = packageFit(null, null, change.packageCount).packageCount;
      next.countSetByUser = true;
      next.reviewed = true;
      break;
    case "choose": {
      const found = findCandidate(line, change.upc);
      // The stored candidate may predate a rating or rule that now refuses it.
      if (found === undefined || !isSendable(annotate(found, context, indexes).candidate)) return line;
      const offerKeys = line.offer ? upcKeys(line.offer.upc) : [];
      const chosenBy: CartChosenBy = upcKeys(found.upc).some((key) => offerKeys.includes(key))
        ? "offer"
        : line.searchTerm !== null
          ? "search"
          : "swap";
      next.selectedUpc = found.upc;
      next.chosenBy = chosenBy;
      next.reviewed = true;
      break;
    }
    case "rate":
      // A thumbs down on the product the user chose takes their choice back: the default is picked again.
      if (
        change.rating === "down" &&
        line.chosenBy !== null &&
        line.chosenBy !== "default" &&
        line.selectedUpc !== null &&
        upcKeys(line.selectedUpc).some((key) => upcKeys(change.upc).includes(key))
      ) {
        next.chosenBy = "default";
      }
      break;
    case "refresh":
      break;
  }

  const options = candidates.map((candidate) => annotate(candidate, context, indexes));
  const pickContext: PickContext = { ...context, approvedOnly: context.approvedOnly || next.searchTerm !== null };
  const choice = choose(options, pickContext);
  const chosenOption =
    next.chosenBy !== null && next.chosenBy !== "default" ? findOption(options, next.selectedUpc) : undefined;
  const userChoice = chosenOption !== undefined && isSendable(chosenOption.candidate) ? chosenOption : undefined;
  const selected = userChoice ?? choice.chosen ?? undefined;
  if (userChoice === undefined) next.chosenBy = selected === undefined ? null : "default";
  const selectedUpc = selected?.candidate.upc ?? null;
  const userMoved = change.kind === "choose" || change.kind === "keepUsual";
  if (selectedUpc !== line.selectedUpc && !userMoved) next.reviewed = false;
  next.selectedUpc = selectedUpc;

  const previous = line.selectedUpc === null ? undefined : findCandidate(line, line.selectedUpc);
  if (next.countSetByUser && !sameSize(previous, selected?.candidate)) next.countSetByUser = false;
  if (!next.countSetByUser) next.packageCount = selected?.fit.packageCount ?? 1;
  // The picker's own fit keeps `capped`, which a fixed count of 24 can't tell.
  const fit =
    selected === undefined
      ? null
      : next.countSetByUser
        ? packageFit(context.need, selected.size, next.packageCount)
        : selected.fit;
  const keepNotSearched = line.reviewReason === "notSearched" && change.kind !== "search";
  const reviewReason =
    selected === undefined || fit === null
      ? keepNotSearched
        ? "notSearched"
        : noPickReason(options, pickContext)
      : pickedReason(selected, fit, context);
  if (userMoved && reviewReason !== null && !(line.reviewed && selectedUpc === line.selectedUpc)) {
    next.reviewed = false;
  }
  next.reviewReason = reviewReason;
  next.status = next.skipReason !== null ? "skipped" : reviewReason === null ? "matched" : "needsReview";
  next.surplusNote = fit === null ? null : describeSurplus(context.need, fit);
  next.pick = choice.pick;
  const offerAnswered =
    change.kind === "keepUsual"
      ? !next.reviewed
      : change.kind !== "search" &&
        line.chosenBy === "default" &&
        line.offer === null &&
        selectedUpc === line.selectedUpc;
  next.offer = userChoice === undefined && !offerAnswered ? choice.offer : null;
  next.rate = choice.rate;
  next.candidates = orderCandidates(
    options,
    [choice.chosen, findOption(options, choice.offer?.upc), findOption(options, choice.rate?.upc), selected],
    context.need,
  ).map((option) => option.candidate);
  return next;
}

// ---------------------------------------------------------------------------
// Review and totals

export type ReviewGroup = "needsReview" | "question" | "ready" | "skipped" | "done";

/** The review screen's groups, in the order it lists them. */
export const REVIEW_GROUPS: readonly ReviewGroup[] = ["needsReview", "question", "ready", "skipped", "done"];

/**
 * Review reasons that confirming doesn't clear: Send never sends such a line.
 * `byWeight` is there only while `BY_WEIGHT_QUANTITY_IS_POUNDS` is false, when
 * what a by-weight `quantity` means is unknown.
 */
export const UNSENDABLE_REVIEW_REASONS: readonly CartReviewReason[] = ["byWeight"];

const isUnsendable = (reason: string | null) => reason !== null && UNSENDABLE_REVIEW_REASONS.some((r) => r === reason);

/**
 * Whether a line asks if its product is the user's usual brand: the picker
 * chose it for its brand (`confirmBrand`), and the user hasn't answered.
 * `pick` is how the default was picked, so a product the user chose instead
 * isn't asked about.
 */
export function asksUsualBrand(line: Pick<CartLine, "pick" | "chosenBy" | "reviewed">): boolean {
  return line.pick === "confirmBrand" && line.chosenBy === "default" && !line.reviewed;
}

/**
 * Where review lists a line:
 * - `done`: its task is no longer active;
 * - `skipped`;
 * - `needsReview`: a reason not yet confirmed, a reason confirming doesn't
 *   clear (`UNSENDABLE_REVIEW_REASONS`), or no product at all;
 * - `question`: a product to rate, or (until the user answers) an offer or a
 *   brand's product to confirm;
 * - `ready`.
 */
export function reviewGroup(
  line: Pick<
    CartLine,
    "taskActive" | "status" | "reviewReason" | "reviewed" | "selectedUpc" | "rate" | "offer" | "pick" | "chosenBy"
  >,
): ReviewGroup {
  if (!line.taskActive) return "done";
  if (line.status === "skipped") return "skipped";
  if (
    line.status === "needsReview" &&
    (!line.reviewed || line.selectedUpc === null || isUnsendable(line.reviewReason))
  ) {
    return "needsReview";
  }
  if (line.rate !== null) return "question";
  if ((!line.reviewed && line.offer !== null) || asksUsualBrand(line)) return "question";
  return "ready";
}

/** The product a line sends: what was sent, once it has been; else its selected candidate. */
export function selectedCandidate(
  line: Pick<CartLine, "selected" | "selectedUpc" | "candidates">,
): CartCandidate | null {
  if (line.selected !== null) return line.selected;
  return line.selectedUpc === null ? null : (findCandidate(line, line.selectedUpc) ?? null);
}

/**
 * Whether Send, with no lines named, sends this line: its task is active,
 * it isn't skipped, it has a product, a review reason has been looked at
 * (and isn't one confirming doesn't clear, `UNSENDABLE_REVIEW_REASONS`), and
 * no send has tried it yet.
 */
export function wouldSend(
  line: Pick<
    CartLine,
    "taskActive" | "status" | "reviewReason" | "skipReason" | "selectedUpc" | "reviewed" | "sendResult"
  >,
): boolean {
  return (
    line.taskActive &&
    line.status !== "skipped" &&
    line.skipReason === null &&
    line.selectedUpc !== null &&
    (line.status !== "needsReview" || (line.reviewed && !isUnsendable(line.reviewReason))) &&
    line.sendResult === null
  );
}

/** The estimated total of the lines Send would send, at their prices, in dollars. Ours, not Kroger's. */
export function estimatedTotal(lines: readonly CartLine[]): number {
  let total = 0;
  for (const line of lines) {
    if (!wouldSend(line)) continue;
    const price = selectedCandidate(line)?.price ?? null;
    if (price !== null) total += cents(price) * line.packageCount;
  }
  return total / 100;
}
