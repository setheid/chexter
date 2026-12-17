/**
 * Deal math (Phase 5 T4): what a deal is, which products are deals on which
 * of a recipe's main ingredients, and how recipes rank by them. Pure
 * functions; the recipe-deals route (T6) feeds them Kroger's products, and
 * Phase 6's meal ideas can go through them too, since they take any
 * recipe-shaped input.
 *
 * Everything here works on Kroger's data without changing it: a product's
 * item key and type are internal, for matching, and are never shown. What a
 * deal shows (`Deal`) carries Kroger's strings and prices unchanged.
 *
 * Its own module, imported as `@todo-app/shared/deals`.
 */
import { dayInZone, DAY_MS, type Day } from "./calendar";
import { followMerges } from "./item-merges";
import { groceryItemKey, normalizeItem, singularize, splitBrand } from "./items";
import { KROGER_TERM_MAX_LENGTH, KROGER_TERM_MIN_LENGTH, type KrogerPrice, type KrogerProduct } from "./kroger";
import {
  KROGER_CATEGORY_TYPES,
  KROGER_CONTAINS_LEVEL,
  KROGER_DECLARATION_TAGS,
  KROGER_GLUTEN_ALLERGENS,
  KROGER_NON_GMO_CLAIMS,
  KROGER_ORGANIC_CLAIMS,
  KROGER_STOCK_LEVELS,
} from "./kroger-vocabulary";
import { PRODUCT_TAGS, productTagLabel, type ProductTag } from "./product-tags";
import { productTypeKeyFor, type ProductTypeKey } from "./product-types";
import { effectiveRule, type Profile } from "./profile";
import { SHOW_SAVINGS, type Deal } from "./recipe-deals";

export * from "./recipe-deals";

/**
 * The product types whose ingredients are a recipe's main ones: bought for a
 * meal, so a sale on them is a reason to cook it. Dairy, eggs, pantry goods,
 * bread, rice and tortillas are kept stocked instead, and never count.
 */
export const DEAL_INGREDIENT_TYPES: readonly ProductTypeKey[] = [
  "produce",
  "chicken",
  "beef",
  "pork",
  "turkey",
  "seafood",
  "tofu",
  "pasta",
];

/** A deal is at least this share off the regular price (open question 2)… */
export const DEAL_MIN_DISCOUNT = 0.1;
/** …and at least this many dollars off. */
export const DEAL_MIN_AMOUNT_OFF = 0.25;
/** A promo that ends further out than this has no stated end: Kroger writes far-future dates for those. */
export const NO_STATED_END_DAYS = 180;
/** At most this many searches for one load of a user's recipe deals (open question 11). */
export const RECIPE_TERMS_MAX = 40;

// ---------------------------------------------------------------------------
// Labels → tags

/** Kroger's label strings as compared: case, runs of spaces and a final period ignored. */
function fold(text: string): string {
  return text.replace(/\s+/g, " ").trim().replace(/\.$/, "").toLowerCase();
}

let vocabulary:
  | {
      organic: Set<string>;
      nonGmo: Set<string>;
      gluten: Set<string>;
      contains: string;
      declarations: [ProductTag, string[][]][];
    }
  | undefined;

function labelVocabulary() {
  vocabulary ??= {
    organic: new Set(KROGER_ORGANIC_CLAIMS.map(fold)),
    nonGmo: new Set(KROGER_NON_GMO_CLAIMS.map(fold)),
    gluten: new Set(KROGER_GLUTEN_ALLERGENS.map(fold)),
    contains: fold(KROGER_CONTAINS_LEVEL),
    declarations: PRODUCT_TAGS.map(({ key }) => [key, KROGER_DECLARATION_TAGS[key].map((all) => all.map(fold))]),
  };
  return vocabulary;
}

/**
 * What a product is labeled, as our tags, in `PRODUCT_TAGS` order. A tag is
 * present only on a positive label: its absence means unknown, never "isn't".
 * - `organic`, `nonGmo`: a claim, or the declaration.
 * - `glutenFree`: the declaration, and no allergen that contains gluten.
 * - The rest: their declarations (`KROGER_DECLARATION_TAGS`).
 */
export function productTags(product: Pick<KrogerProduct, "labels">): ProductTag[] {
  const { organicClaim, nonGmoClaim, declarations, allergens } = product.labels;
  const words = labelVocabulary();
  const declared = new Set(declarations.map(fold));
  const tags: ProductTag[] = [];
  for (const [tag, alternatives] of words.declarations) {
    let present = alternatives.some((all) => all.every((declaration) => declared.has(declaration)));
    if (tag === "organic" && organicClaim !== null) present ||= words.organic.has(fold(organicClaim));
    if (tag === "nonGmo" && nonGmoClaim !== null) present ||= words.nonGmo.has(fold(nonGmoClaim));
    if (tag === "glutenFree") {
      present &&= !allergens.some(
        (allergen) => fold(allergen.level) === words.contains && words.gluten.has(fold(allergen.name)),
      );
    }
    if (present) tags.push(tag);
  }
  return tags;
}

// ---------------------------------------------------------------------------
// A product's item and type

/**
 * Words at the end of a product's name that say how it's packed, sold or cut,
 * not what it is: "Chicken Breasts Family Pack", "Baby Spinach Clamshell",
 * "Grape Tomatoes 1 pt", "Lean Ground Turkey 93/7", "Pork Chops Bone-In".
 * `normalizeItem` keeps them, since in a recipe line or a task title they'd
 * be part of the item.
 */
const PRODUCT_NAME_TAILS = [
  "family pack",
  "value pack",
  "family size",
  "party size",
  "jumbo pack",
  "pack",
  "pk",
  "clamshell",
  "bunch",
  "bundle",
  "tray",
  "bag",
  // A cheese or tofu block (Phase 7 T1).
  "block",
  // Paper towels and toilet paper: "… Double Rolls". Never "roll" alone, which would make a dinner roll "dinner".
  "double roll",
  "mega roll",
  "crown",
  "pt",
  "pint",
  "ct",
  "count",
  "on the vine",
  "bone-in",
  "bone in",
  "boneless",
  "skin-on",
  "skin on",
  "skinless",
];
/** A number, a ratio ("93/7") or a percent left at the end of a name. */
const NUMBER_TAIL = /^(?:\d+(?:\.\d+)?%?|\d+\/\d+)$/;

/** A key's words with each made singular, so "chicken breasts family pack" reads "chicken breast family pack". */
function keyWords(key: string): string[] {
  return key.split(" ").filter(Boolean).map(singularize);
}

function stripTails(key: string): string {
  const words = key.split(" ").filter(Boolean);
  let changed = true;
  while (changed && words.length > 1) {
    changed = false;
    if (NUMBER_TAIL.test(words[words.length - 1])) {
      words.pop();
      changed = true;
      continue;
    }
    for (const tail of PRODUCT_NAME_TAILS) {
      const tailWords = tail.split(" ");
      if (tailWords.length >= words.length) continue;
      const end = words.slice(-tailWords.length).map(singularize);
      if (end.join(" ") === tail) {
        words.splice(-tailWords.length);
        changed = true;
        break;
      }
    }
  }
  if (words.length === 0) return "";
  words[words.length - 1] = singularize(words[words.length - 1]);
  return words.join(" ");
}

const MARKS = /[®™]/g;

/** The text before a description's first ® or ™, and what follows it; null unless both are there. */
function splitAtFirstMark(description: string): { leading: string; rest: string } | null {
  const firstMark = description.search(MARKS);
  if (firstMark <= 0) return null;
  const leading = description.slice(0, firstMark).replace(MARKS, "").replace(/\s+/g, " ").trim();
  const rest = description
    .slice(firstMark + 1)
    .replace(MARKS, "")
    .trim();
  return leading && rest ? { leading, rest } : null;
}

/**
 * A product's description split into the brand it leads with and the rest.
 * The brand is, in order:
 * - the text before the first ® or ™, when it's the `brand` field:
 *   "Example Farms® Chicken Thighs". A mark further in names something else
 *   ("… with Example Rub® Seasoning");
 * - else the `brand` field, when the description starts with it;
 * - else, with no `brand` field, one of Kroger's own brands (`splitBrand`).
 *   With no field, a mark alone isn't taken as the end of a brand:
 *   "Chicken Thighs with Example Glaze™ Red Onions" is no red onion.
 * The rest has no marks left, so `normalizeItem` doesn't split it again.
 */
function splitProductName(product: Pick<KrogerProduct, "brand" | "description">): {
  brand: string | null;
  rest: string;
} {
  const description = product.description.trim();
  const field = product.brand?.trim() || null;
  const marked = splitAtFirstMark(description);
  if (marked && field !== null && sameBrand(marked.leading, field)) return { brand: marked.leading, rest: marked.rest };
  const unmarked = description.replace(MARKS, "");
  if (
    field !== null &&
    unmarked.toLowerCase().startsWith(field.toLowerCase()) &&
    /^\s+\S/.test(unmarked.slice(field.length))
  ) {
    return { brand: unmarked.slice(0, field.length), rest: unmarked.slice(field.length).trim() };
  }
  if (field === null) {
    const own = splitBrand(unmarked);
    if (own.brand !== null) return own;
  }
  return { brand: null, rest: unmarked.trim() };
}

/** "Chicken Thighs with Example Glaze": what follows "with" is how it's prepared, not what it is. */
const WITH_CLAUSE = /\s+with\s+.*$/iu;

/**
 * The item a product is, as a recipe line would name it: `normalizeItem` of
 * its description with its leading brand taken off (`splitProductName`), any
 * "with …" clause cut, and packaging and cut words off the end. When words
 * come off the end, the rest is normalized again, so an alias they hid
 * applies ("Scallions Bunch" is a green onion). Internal, for matching;
 * never shown.
 */
export function productItemKey(product: Pick<KrogerProduct, "brand" | "description">): string {
  const normalized = normalizeItem(splitProductName(product).rest.replace(WITH_CLAUSE, ""));
  const stripped = stripTails(normalized);
  return stripped === normalized ? stripped : normalizeItem(stripped);
}

/**
 * The brand a product is sold under, for brand rules: Kroger's `brand` field,
 * else the text before its description's first ® or ™, else one of Kroger's
 * own brands it starts with. Looser than `splitProductName`, since a wrong
 * guess here only fails to equal a brand the user named. Never shown: a deal
 * shows the field unchanged.
 */
export function productBrand(product: Pick<KrogerProduct, "brand" | "description">): string | null {
  return (
    product.brand?.trim() || splitAtFirstMark(product.description.trim())?.leading || splitProductName(product).brand
  );
}

/**
 * A product's type: its item's (`productTypeKeyFor`), else the first of its
 * categories that holds one type (`KROGER_CATEGORY_TYPES`), else null.
 * Computed per request, never stored.
 */
export function productTypeForProduct(itemKey: string, categories: readonly string[]): ProductTypeKey | null {
  const own = productTypeKeyFor(itemKey);
  if (own !== null) return own;
  for (const category of categories) {
    if (Object.hasOwn(KROGER_CATEGORY_TYPES, category)) return KROGER_CATEGORY_TYPES[category];
  }
  return null;
}

/** A product as the deal math reads it: Kroger's record, plus its item, type and tags. */
export type DealProduct = KrogerProduct & {
  itemKey: string;
  productTypeKey: ProductTypeKey | null;
  tags: ProductTag[];
};

/** Adds a product's item, type and tags. A copy: Kroger's record is never changed. */
export function toDealProduct(product: KrogerProduct): DealProduct {
  const itemKey = productItemKey(product);
  return {
    ...product,
    itemKey,
    productTypeKey: productTypeForProduct(itemKey, product.categories),
    tags: productTags(product),
  };
}

// ---------------------------------------------------------------------------
// Relevance

export type MatchKind = "exact" | "close";

/**
 * What the matcher answers: a match, or `ambiguous` where a missing type
 * leaves code unable to tell (Phase 6 T10), for the model to settle.
 */
export type ProductMatch = MatchKind | "ambiguous";

/**
 * Items that end with another item's name but are something else: green
 * onions aren't onions, nor sweet potatoes potatoes. A product that is one of
 * these never matches the shorter item, either way round: chocolate milk is
 * neither milk nor chocolate for the cart (Phase 7 T1), nor almond milk
 * almonds. Keys as `normalizeItem` writes them.
 */
export const DISTINCT_ITEMS = [
  "green onion",
  "sweet potato",
  "turkey bacon",
  "chocolate milk",
  "strawberry milk",
  "almond milk",
  "oat milk",
  "soy milk",
  "coconut milk",
  "condensed milk",
  "evaporated milk",
  "bread crumb",
];

/**
 * Types whose names end with what the thing is: a grape tomato is a tomato,
 * not a grape. For these, a close match must end with the item, as for an
 * item of unknown type. Meat and pasta names lead with what they are
 * ("chicken thigh" is chicken, "penne rigate" is penne), so theirs can match
 * anywhere.
 */
const ENDS_WITH_ITEM_TYPES: ReadonlySet<string> = new Set(["produce"]);

/** Where `needle` first appears in `haystack` as a run of whole words; -1 if it doesn't. */
function indexOfRun(haystack: readonly string[], needle: readonly string[]): number {
  if (needle.length === 0) return -1;
  for (let at = 0; at + needle.length <= haystack.length; at++) {
    if (needle.every((word, i) => haystack[at + i] === word)) return at;
  }
  return -1;
}

/**
 * Whether a product is a deal candidate for an item, and how well it fits:
 * - `exact`: the product's item is the item.
 * - `close`: the item's words appear, in order and together, as whole words
 *   in the product's item ("onion" in "red onion"), and the two types agree.
 *   Where the item's type is unknown, or is produce, the product's item must
 *   end with it ("grape tomato" isn't `grape`).
 * - `ambiguous` (Phase 6 T10): the item's words appear as for `close`, but a
 *   missing type leaves it undecided: the item's type is unknown and the
 *   product's item doesn't end with it ("lamb shank" in "lamb shank osso
 *   buco"), or the product's type is unknown ("pork shoulder" in "pork
 *   shoulder roast"). It counts only when the model says the product is the
 *   item (`ingredientDeals`' `sameItem`).
 * - null otherwise: "chicken thigh seasoning" isn't `chicken thigh`, nor
 *   "tomato sauce" `tomato`, nor "egg noodle" `egg`, since their types differ.
 *   A produce item the product's item doesn't end with is null too, whatever
 *   the types: where the item's words sit decides that, not a type.
 *
 * `itemTypeKey` is the item's type: the user's own for it, else
 * `productTypeKeyFor(itemKey)`.
 */
export function matchProductToItem(
  itemKey: string,
  product: Pick<DealProduct, "itemKey" | "productTypeKey">,
  itemTypeKey: string | null = productTypeKeyFor(itemKey),
): ProductMatch | null {
  if (!itemKey || !product.itemKey) return null;
  if (product.itemKey === itemKey) return "exact";
  const item = keyWords(itemKey);
  const found = keyWords(product.itemKey);
  if (item.join(" ") === found.join(" ")) return "exact";
  const at = indexOfRun(found, item);
  if (at === -1) return null;
  for (const distinct of DISTINCT_ITEMS) {
    const words = keyWords(distinct);
    if (words.length > item.length && indexOfRun(words, item) !== -1 && indexOfRun(found, words) !== -1) {
      return null;
    }
  }
  const endsWithItem = at + item.length === found.length;
  if (itemTypeKey === null) return endsWithItem ? "close" : "ambiguous";
  if (ENDS_WITH_ITEM_TYPES.has(itemTypeKey) && !endsWithItem) return null;
  if (product.productTypeKey === null) return "ambiguous";
  return product.productTypeKey === itemTypeKey ? "close" : null;
}

// ---------------------------------------------------------------------------
// Detection

export type DetectedDeal = {
  /** The share off the regular price, 0–1. For ranking only; never shown. */
  discount: number;
  /** Kroger's expiry, unchanged; null when it gave none that parsed. */
  expiresAt: string | null;
  /** The expiry's calendar day in the store's zone; null with no stated end. */
  endsDay: Day | null;
  noStatedEnd: boolean;
};

/**
 * Whether a price is a deal now: a promo below a positive regular price, at
 * least `DEAL_MIN_DISCOUNT` and `DEAL_MIN_AMOUNT_OFF` off, that hasn't ended.
 * (T1 found `effectiveDate` is when the price took effect, not when a promo
 * starts, so there's no start to check.) An expiry more than
 * `NO_STATED_END_DAYS` out, or none, is no stated end. `timezone` is the
 * store's IANA zone.
 */
export function detectDeal(
  price: KrogerPrice | null,
  { now, timezone }: { now: Date; timezone: string },
): DetectedDeal | null {
  if (!price || price.promo === null || !(price.regular > 0)) return null;
  // In cents, so 4.29 − 3.99 is 30, not 0.29999…
  const regular = Math.round(price.regular * 100);
  const off = regular - Math.round(price.promo * 100);
  if (off <= 0 || off < Math.round(DEAL_MIN_AMOUNT_OFF * 100)) return null;
  const discount = off / regular;
  if (discount < DEAL_MIN_DISCOUNT) return null;

  if (price.expiresAt === null) return { discount, expiresAt: null, endsDay: null, noStatedEnd: true };
  const expires = Date.parse(price.expiresAt);
  if (Number.isNaN(expires)) return { discount, expiresAt: null, endsDay: null, noStatedEnd: true };
  if (expires < now.getTime()) return null;
  if (expires - now.getTime() > NO_STATED_END_DAYS * DAY_MS) {
    return { discount, expiresAt: price.expiresAt, endsDay: null, noStatedEnd: true };
  }
  return { discount, expiresAt: price.expiresAt, endsDay: dayInZone(price.expiresAt, timezone), noStatedEnd: false };
}

// ---------------------------------------------------------------------------
// Which ingredients count

/**
 * Whether an ingredient is a main one, whose sale marks its recipe:
 * - false for a `bulk` ingredient (a pantry staple) or a type not in
 *   `DEAL_INGREDIENT_TYPES`;
 * - true for a listed type;
 * - "unknown" for no type: it's searched, and each matched product's type
 *   settles it.
 */
export function ingredientCounts(ingredient: { bulk: boolean }, productTypeKey: string | null): boolean | "unknown" {
  if (ingredient.bulk) return false;
  if (productTypeKey === null) return "unknown";
  return (DEAL_INGREDIENT_TYPES as readonly string[]).includes(productTypeKey);
}

// ---------------------------------------------------------------------------
// Terms for one load

/** A recipe as the deal math takes it: a saved recipe, or a Phase 6 idea. */
export type RecipeLike = { id: string; ingredients: readonly { id: string; name: string; bulk: boolean }[] };

/** What the user has said about an item, as far as deals care (`itemSettings`). */
export type ItemSettingLike = {
  itemKey: string;
  store?: string | null;
  mergeInto?: string | null;
  productTypeKey?: string | null;
};

type SettingIndex = Map<string, ItemSettingLike>;

function indexSettings(settings: readonly ItemSettingLike[]): SettingIndex {
  return new Map(settings.map((setting) => [setting.itemKey, setting]));
}

/** The item's type: the user's own for it, else the item map's. */
function itemTypeOf(itemKey: string, index: SettingIndex): string | null {
  return index.get(itemKey)?.productTypeKey ?? productTypeKeyFor(itemKey);
}

/** An item key as a search term: the key, when Kroger would take it and it's a clean item; else null. */
export function searchTermFor(itemKey: string): string | null {
  if (itemKey.length < KROGER_TERM_MIN_LENGTH || itemKey.length > KROGER_TERM_MAX_LENGTH) return null;
  return normalizeItem(itemKey) === itemKey ? itemKey : null;
}

export type RecipeTerms = {
  /** What to search for, the items used by the most recipes first; at most `RECIPE_TERMS_MAX`. */
  terms: string[];
  /**
   * Each counted ingredient's id → its item, merges resolved. Includes
   * ingredients whose item wasn't searched (past the cap, or not a usable
   * term): they simply have no deals. Nothing after this re-derives an
   * ingredient's item from its name.
   */
  ingredientItems: Map<string, string>;
};

/**
 * The searches for one load of a user's recipe deals. Each ingredient's item
 * is `groceryItemKey(name)` with the user's merges followed. Kept: items
 * that count or are unknown (`ingredientCounts`), not bought at another store,
 * each once. A line that names no item is skipped. Ordered by how many recipes use them (then by key), capped.
 */
export function selectRecipeTerms({
  recipes,
  settings,
}: {
  recipes: readonly RecipeLike[];
  settings: readonly ItemSettingLike[];
}): RecipeTerms {
  const index = indexSettings(settings);
  const ingredientItems = new Map<string, string>();
  const recipesByItem = new Map<string, Set<string>>();

  for (const recipe of recipes) {
    for (const ingredient of recipe.ingredients) {
      // A line that names no item ("2 lbs") is no ingredient to mark.
      if (normalizeItem(ingredient.name) === "") continue;
      const itemKey = followMerges(groceryItemKey(ingredient.name), (key) => index.get(key));
      if (index.get(itemKey)?.store) continue;
      if (ingredientCounts(ingredient, itemTypeOf(itemKey, index)) === false) continue;
      ingredientItems.set(ingredient.id, itemKey);
      const using = recipesByItem.get(itemKey) ?? new Set<string>();
      using.add(recipe.id);
      recipesByItem.set(itemKey, using);
    }
  }

  const terms = [...recipesByItem.entries()]
    .filter(([itemKey]) => searchTermFor(itemKey) !== null)
    .sort(([a, aRecipes], [b, bRecipes]) => bRecipes.size - aRecipes.size || (a < b ? -1 : a > b ? 1 : 0))
    .slice(0, RECIPE_TERMS_MAX)
    .map(([itemKey]) => itemKey);
  return { terms, ingredientItems };
}

// ---------------------------------------------------------------------------
// Deals per ingredient

/** A deal on one item, with what ranks it. Only `deal` is sent to the screen. */
export type ItemDeal = {
  deal: Deal;
  discount: number;
  match: MatchKind;
};

/** A UPC as compared: Kroger pads to 13 digits, receipts and entries may not. */
function upcKey(upc: string): string {
  return upc.replace(/^0+/, "");
}

function sameBrand(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** The notes a deal shows, in order: why it's first, what it's labeled, and low stock. */
function dealNotes({
  usual,
  tags,
  required,
  preferredTags,
  preferredBrand,
  stockLevel,
}: {
  usual: boolean;
  tags: readonly ProductTag[];
  required: ReadonlySet<ProductTag>;
  preferredTags: ReadonlySet<ProductTag>;
  preferredBrand: boolean;
  stockLevel: string | null;
}): string[] {
  const notes: string[] = [];
  if (usual) notes.push("Your usual");
  if (preferredBrand) notes.push("A brand you prefer");
  for (const tag of tags) {
    const label = productTagLabel(tag);
    if (required.has(tag)) notes.push(`Labeled ${label}, as your rule requires`);
    else if (preferredTags.has(tag)) notes.push(`Labeled ${label}, which you prefer`);
    else notes.push(`Labeled ${label}`);
  }
  if (stockLevel === KROGER_STOCK_LEVELS.low) notes.push("Low stock");
  return notes;
}

/** What the deal math reads besides the products: the user's data and the store's clock. */
type DealContext = {
  purchaseItems: readonly { itemKey: string; products: readonly { upc: string | null }[] }[];
  settings: readonly ItemSettingLike[];
  profile: Pick<Profile, "productTypeRules" | "defaultQualityTier">;
  now: Date;
  timezone: string;
};

/** A product that would be a deal on an item, as `judgeProduct` found it. */
type Candidate = {
  match: ProductMatch;
  detected: DetectedDeal;
  /** The price, with its promo: a deal always has one. */
  price: { regular: number; promo: number };
  rule: ReturnType<typeof effectiveRule>;
  brand: string | null;
};

/**
 * Whether a product would be a deal on an item, before any verdict: it
 * matches (an `ambiguous` match taken as the item, with the item's type when
 * it has none of its own), its type is a main-ingredient type, it's in stock,
 * it's a deal now, and the item's rule lets it through. Null otherwise.
 */
function judgeProduct(
  itemKey: string,
  itemType: string | null,
  product: DealProduct,
  { profile, now, timezone }: Pick<DealContext, "profile" | "now" | "timezone">,
): Candidate | null {
  const match = matchProductToItem(itemKey, product, itemType);
  if (match === null) return null;
  // A product named as the item, that neither its name nor its category
  // types, takes the item's type: the user's setting fixes an untyped meat.
  // So does one the model is asked about, since it counts only as the item.
  const productType = product.productTypeKey ?? (match === "close" ? null : itemType);
  if (productType === null || !(DEAL_INGREDIENT_TYPES as readonly string[]).includes(productType)) return null;
  if (product.stockLevel === KROGER_STOCK_LEVELS.out) return null;
  const detected = detectDeal(product.price, { now, timezone });
  if (detected === null || product.price === null || product.price.promo === null) return null;

  const rule = effectiveRule(profile, itemType ?? productType);
  const brand = productBrand(product);
  if (brand !== null && rule.avoidBrands.some((avoided) => sameBrand(avoided, brand))) return null;
  if (rule.avoidTags.some((tag) => product.tags.includes(tag))) return null;
  if (!rule.require.every((tag) => product.tags.includes(tag))) return null;
  return { match, detected, price: { regular: product.price.regular, promo: product.price.promo }, rule, brand };
}

/** Each product once, as one search's product can come back from another's. */
function uniqueProducts(products: readonly DealProduct[]): DealProduct[] {
  return [...new Map(products.map((product) => [product.productId, product])).values()];
}

/** A pair for the model to settle (T10): an item, and a product matched to it as `ambiguous`. */
export type AmbiguousPair = { itemKey: string; product: DealProduct };

/**
 * The `ambiguous` pairs that would be deals if the model said the product is
 * the item: every other check `ingredientDeals` makes passes. In the terms'
 * order (items in the most recipes first), each pair once. A pair that
 * couldn't count anyway (not on sale, out of stock, refused by a rule, not a
 * main ingredient) isn't listed, so nothing is asked about it.
 */
export function ambiguousPairs({
  products,
  terms,
  ...context
}: DealContext & { products: readonly DealProduct[]; terms: readonly string[] }): AmbiguousPair[] {
  const index = indexSettings(context.settings);
  const unique = uniqueProducts(products);
  const pairs: AmbiguousPair[] = [];
  for (const itemKey of new Set(terms)) {
    const itemType = itemTypeOf(itemKey, index);
    for (const product of unique) {
      if (judgeProduct(itemKey, itemType, product, context)?.match === "ambiguous") pairs.push({ itemKey, product });
    }
  }
  return pairs;
}

/**
 * The deals on each searched item, by item key; only items with at least
 * one. A product counts for an item when it matches (`exact`, or `close`),
 * its type is a main-ingredient type, and it's a deal now. A product with no
 * type of its own that matches `exact` takes the item's type (the user's, or
 * the item map's). It counts for
 * every item it matches (a red onion on sale marks "red onion" and
 * "onion"), and once within each.
 *
 * An `ambiguous` match counts only when `sameItem` says the product is the
 * item (the model's verdict, T10), and then as `close`, taking the item's
 * type when it has none. Without `sameItem`, none counts, as in Phase 5.
 *
 * Left out: a product that's out of stock at the store (a sale the user can't
 * buy is no reason to cook), and a product of a brand or tag the item's rule
 * avoids, or missing a tag it requires (the item's type's rule, or the product's when the item's
 * type is unknown). The brand is `productBrand`'s, so a brand named only in
 * the description still counts. Within an item: the user's usual first, then what a rule
 * prefers, then exact matches, then by discount.
 */
export function ingredientDeals({
  products,
  terms,
  purchaseItems,
  settings,
  profile,
  now,
  timezone,
  showSavings = SHOW_SAVINGS,
  sameItem = () => false,
}: DealContext & {
  products: readonly DealProduct[];
  terms: readonly string[];
  showSavings?: boolean;
  /** Whether the model said the product is the item, for an `ambiguous` match. */
  sameItem?: (itemKey: string, productId: string) => boolean;
}): Map<string, ItemDeal[]> {
  const index = indexSettings(settings);
  const bought = new Map(
    purchaseItems.map((item) => [
      item.itemKey,
      new Set(item.products.flatMap((product) => (product.upc ? [upcKey(product.upc)] : []))),
    ]),
  );
  // One search's product can come back from another; each is judged once per item.
  const unique = uniqueProducts(products);
  const deals = new Map<string, ItemDeal[]>();

  for (const itemKey of new Set(terms)) {
    const itemType = itemTypeOf(itemKey, index);
    const usualUpcs = bought.get(itemKey) ?? new Set<string>();
    const ranked: (ItemDeal & { usual: boolean; preferred: boolean; productId: string })[] = [];

    for (const product of unique) {
      const candidate = judgeProduct(itemKey, itemType, product, { profile, now, timezone });
      if (candidate === null) continue;
      if (candidate.match === "ambiguous" && !sameItem(itemKey, product.productId)) continue;
      const match: MatchKind = candidate.match === "ambiguous" ? "close" : candidate.match;
      const { detected, rule, brand } = candidate;

      const usual = usualUpcs.has(upcKey(product.upc));
      const preferredTags = new Set(rule.preferTags.filter((tag) => product.tags.includes(tag)));
      const preferredBrand = brand !== null && rule.preferBrands.some((preferred) => sameBrand(preferred, brand));
      const deal: Deal = {
        productId: product.productId,
        brand: product.brand,
        description: product.description,
        size: product.size,
        soldBy: product.soldBy,
        promoPrice: candidate.price.promo,
        regularPrice: showSavings ? candidate.price.regular : null,
        endsDay: detected.endsDay,
        tags: product.tags,
        notes: dealNotes({
          usual,
          tags: product.tags,
          required: new Set(rule.require),
          preferredTags,
          preferredBrand,
          stockLevel: product.stockLevel,
        }),
        usual,
        stockLevel: product.stockLevel,
      };
      ranked.push({
        deal,
        discount: detected.discount,
        match,
        usual,
        preferred: preferredBrand || preferredTags.size > 0,
        productId: product.productId,
      });
    }

    if (ranked.length === 0) continue;
    ranked.sort(
      (a, b) =>
        Number(b.usual) - Number(a.usual) ||
        Number(b.preferred) - Number(a.preferred) ||
        Number(a.match === "close") - Number(b.match === "close") ||
        b.discount - a.discount ||
        (a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0),
    );
    deals.set(
      itemKey,
      ranked.map(({ deal, discount, match }) => ({ deal, discount, match })),
    );
  }
  return deals;
}

// ---------------------------------------------------------------------------
// Ranking recipes

export type RankableRecipe = RecipeLike & { name: string; updatedAt: string };

export type RankedRecipe = {
  recipeId: string;
  updatedAt: string;
  onSale: { ingredientId: string; itemKey: string }[];
  onSaleCount: number;
  mainCount: number;
};

/**
 * The recipes with at least one main ingredient on sale, best first: by how
 * many are on sale, then the share of the recipe's main ingredients that is,
 * then the best discount among them, then the name (open question 13). An
 * ingredient's item is the one `selectRecipeTerms` resolved, so an
 * ingredient merged into another item is marked by that item's deals. "Good
 * this week" is the first `GOOD_THIS_WEEK_MAX`.
 *
 * Counts are of items, not lines: a recipe with "1 onion, diced" and "1/2
 * onion, sliced" has one main ingredient, and one on sale when onions are.
 * `onSale` still lists both lines, so each is marked.
 */
export function rankRecipesOnSale({
  recipes,
  ingredientItems,
  dealsByItem,
}: {
  recipes: readonly RankableRecipe[];
  ingredientItems: ReadonlyMap<string, string>;
  dealsByItem: ReadonlyMap<string, readonly { discount: number }[]>;
}): RankedRecipe[] {
  const scored = recipes.flatMap((recipe) => {
    const mainItems = new Set<string>();
    const saleItems = new Set<string>();
    let bestDiscount = 0;
    const onSale: RankedRecipe["onSale"] = [];
    for (const ingredient of recipe.ingredients) {
      const itemKey = ingredientItems.get(ingredient.id);
      if (itemKey === undefined) continue;
      mainItems.add(itemKey);
      const itemDeals = dealsByItem.get(itemKey);
      if (!itemDeals || itemDeals.length === 0) continue;
      onSale.push({ ingredientId: ingredient.id, itemKey });
      saleItems.add(itemKey);
      bestDiscount = Math.max(bestDiscount, ...itemDeals.map((deal) => deal.discount));
    }
    if (onSale.length === 0) return [];
    const onSaleCount = saleItems.size;
    const mainCount = mainItems.size;
    return [{ recipe, onSale, onSaleCount, mainCount, share: onSaleCount / mainCount, bestDiscount }];
  });

  scored.sort(
    (a, b) =>
      b.onSaleCount - a.onSaleCount ||
      b.share - a.share ||
      b.bestDiscount - a.bestDiscount ||
      a.recipe.name.localeCompare(b.recipe.name) ||
      (a.recipe.id < b.recipe.id ? -1 : a.recipe.id > b.recipe.id ? 1 : 0),
  );
  return scored.map(({ recipe, onSale, onSaleCount, mainCount }) => ({
    recipeId: recipe.id,
    updatedAt: recipe.updatedAt,
    onSale,
    onSaleCount,
    mainCount,
  }));
}
