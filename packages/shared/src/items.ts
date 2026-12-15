/**
 * Item identity (Phase 4 T2). `normalizeItem` turns a recipe line, a task
 * title or a product title into the item a person would say: "2 lbs boneless
 * chicken thighs, diced" and "Chicken Thigh" are both `chicken thigh`. The
 * purchase ledger, generated grocery lines and product rules all join on this
 * key, so a change here re-keys them: the expected-key table in
 * `test/fixtures/item-lines.ts` is the review surface.
 *
 * Deterministic on purpose. The Claude fallback for keys this can't settle is
 * Phase 6; until then the user merges items on Purchase history.
 */
import { NORMALIZED_INGREDIENT_NAME_MAX_LENGTH } from "./meal-plans";
import { parseLeadingAmount } from "./amounts";

/**
 * Exact-match synonyms, applied to the finished key (so the keys are
 * singular). Every target is its own key: `normalizeItem(target) === target`.
 */
export const ITEM_ALIASES: Readonly<Record<string, string>> = {
  scallion: "green onion",
  "spring onion": "green onion",
  "garbanzo bean": "chickpea",
  garbanzo: "chickpea",
  capsicum: "bell pepper",
  courgette: "zucchini",
  aubergine: "eggplant",
  rocket: "arugula",
  prawn: "shrimp",
  "minced beef": "ground beef",
  "icing sugar": "powdered sugar",
  "confectioners sugar": "powdered sugar",
  "confectioners' sugar": "powdered sugar",
  "bicarbonate of soda": "baking soda",
  evoo: "extra-virgin olive oil",
  // The British spelling ("chillies" singularizes straight to "chili").
  chilli: "chili",
  // Kroger's titles say "Vitamin D Whole Milk" for plain whole milk, and
  // spell out the fat level that people shorten.
  "vitamin d whole milk": "whole milk",
  "vitamin d milk": "whole milk",
  "2% milk": "2% reduced fat milk",
  "1% milk": "1% lowfat milk",
};

/**
 * Kroger's own brands. A product title usually marks its brand with ® or ™,
 * but not always ("Kroger 1% Lowfat Chocolate Milk"), and receipts never do.
 * Longest first, so "Simple Truth Organic" wins over "Simple Truth".
 */
export const KROGER_OWN_BRANDS = [
  "Simple Truth Organic",
  "Simple Truth",
  "Private Selection",
  "Heritage Farm",
  "Kroger",
] as const;

const TRADEMARKS = /[®™©]/g;

/**
 * A product title's brand and the rest. The brand is the text before the last
 * ® or ™ ("Simple Truth Organic® 2% Milk" → "Simple Truth Organic"), or else
 * one of `KROGER_OWN_BRANDS` at the start, followed by more text. Otherwise
 * there's no brand and `rest` is the whole (trimmed) text.
 */
export function splitBrand(text: string): { brand: string | null; rest: string } {
  const lastMark = Math.max(text.lastIndexOf("®"), text.lastIndexOf("™"));
  if (lastMark !== -1) {
    const brand = text.slice(0, lastMark).replace(TRADEMARKS, "").replace(/\s+/g, " ").trim();
    return { brand: brand || null, rest: text.slice(lastMark + 1).trim() };
  }
  const trimmed = text.trim();
  const lower = trimmed.toLowerCase();
  for (const brand of KROGER_OWN_BRANDS) {
    const prefix = brand.toLowerCase();
    if (lower.startsWith(prefix) && /^\s+\S/.test(trimmed.slice(prefix.length))) {
      return { brand: trimmed.slice(0, prefix.length), rest: trimmed.slice(prefix.length).trim() };
    }
  }
  return { brand: null, rest: trimmed };
}

// The word lists the patterns are built from. Literals only at the top level,
// so a bundle that never calls normalizeItem drops all of this; the patterns
// are built on first use.

/** Units and packages a leading amount counts ("2 cans", "1 bunch", "3 tbsp."). */
const UNITS_WITH_PLURAL_S = [
  ...["lb", "pound", "ounce", "gram", "kilogram", "liter", "litre", "cup", "tablespoon", "teaspoon"],
  ...["quart", "pint", "gallon", "can", "jar", "bottle", "bag", "package", "pkg", "packet", "pack"],
  ...["head", "clove", "sprig", "slice", "stalk", "piece", "container", "carton", "block", "stick"],
  ...["tin", "tub", "ear", "handful"],
];
const OTHER_UNITS = [
  ...["oz", "g", "kg", "ml", "l", "tbsp", "tbs", "tsp", "qt", "pt", "gal", "ct", "fl oz"],
  ...["bunch", "bunches", "pinch", "pinches", "dash", "dashes", "box", "boxes", "loaf", "loaves", "dozen"],
];
/**
 * Removed from the end only right after a size ("… 16 fl. oz. Bottle"), so
 * "water bottle" and "tea bags" keep theirs.
 */
const PACKAGES_WITH_PLURAL_S = ["bottle", "bag", "jar", "can", "carton", "package", "pkg", "pack", "container", "tub"];
const OTHER_PACKAGES = ["box", "boxes", "pouch", "pouches"];
/** Container sizes that need no number ("half gallon", "blueberry pints"). */
const SIZE_WORDS = ["half gallon", "gallon", "quart", "pint"];
// A number, or a range ("1-2", "1 to 2"), and a size unit: "16 fl. oz.", "12 ct", "2lb", "1-2 lbs".
const SIZE_UNIT = "(?:fl\\.?\\s*oz|oz|ounces?|lbs?|pounds?|g|grams?|kg|ml|l|liters?|litres?|ct|count|pk|qt|gal)";
const SIZE_NUMBER = "(?:\\d+(?:\\.\\d+)?|\\d+/\\d+|\\.\\d+)";

/**
 * Words that never change which product you'd pick. Organic is a quality tier
 * and gluten-free a product-type rule's tag, each applied when an ingredient
 * resolves to a product, so "gluten-free spaghetti" is the item "spaghetti"
 * (decided with the owner 2026-12-14, before any item keys were stored).
 * Words that do change it (ground, diced, frozen, whole, 2%, …) stay.
 */
const DESCRIPTORS = [
  "extra-large",
  "extra large",
  "fresh",
  "freshly",
  "large",
  "medium",
  "small",
  "jumbo",
  "ripe",
  "boneless",
  "skinless",
  "organic",
  "gluten-free",
  "gluten free",
  // Product titles' word for the default variant ("Philadelphia® Original Cream Cheese").
  "original",
];

const withPluralS = (words: readonly string[]) => words.flatMap((word) => [word, `${word}s`]);
const alternation = (words: readonly string[]) =>
  words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+")).join("|");
// No lookbehind in these patterns: Safari before 16.4 can't parse it, so the
// first item key the app worked out there threw a SyntaxError. A pattern that
// must not follow some character matches the character before it instead, as
// group 1 (empty at the start), and is replaced with "$1 " to keep it. A match
// ends in a letter or ".", never a character group 1 accepts, so a match can't
// use up the character the next one needs.
const NOT_AFTER_WORD = "(^|[^\\p{L}\\p{N}-])";
const NOT_AFTER_NUMBER = "(^|[^\\p{L}\\p{N}.])";

// A word, as these patterns match one: not inside a longer word, number or
// hyphenated compound ("medium" isn't removed from "medium-grain").
const wordPattern = (words: readonly string[]) =>
  new RegExp(`${NOT_AFTER_WORD}(?:${alternation(words)})(?![\\p{L}\\p{N}-])`, "gu");

function buildPatterns() {
  const size = `(?:${SIZE_NUMBER}\\s*(?:-|–|to)\\s*)?${SIZE_NUMBER}\\s*-?\\s*${SIZE_UNIT}\\.?(?![\\p{L}\\p{N}])`;
  const unit = `(?:${alternation([...withPluralS(UNITS_WITH_PLURAL_S), ...OTHER_UNITS])})\\.?(?![\\p{L}\\p{N}-])`;
  const packageWord = `(?:${alternation([...withPluralS(PACKAGES_WITH_PLURAL_S), ...OTHER_PACKAGES])})`;
  // Plurals too, so a last word that singularizes to one ("pints", "originals")
  // is gone on the first pass, not the second.
  const descriptor = `(?:${alternation(withPluralS(DESCRIPTORS))})`;
  return {
    /** A size where the amount goes ("12-oz bag", "2 x 400g cans"): it stands in for the amount. */
    leadingSize: new RegExp(`^(?:${SIZE_NUMBER}\\s*[x×]\\s*)?${size}\\s*`, "u"),
    /** After an amount, descriptors before its unit ("2 large cloves garlic"). */
    leadingDescriptors: new RegExp(`^(?:${descriptor}\\s+)+`, "u"),
    /** After an amount: its unit, and "of" ("2 cans of beans"). */
    leadingUnit: new RegExp(`^${unit}\\s*(?:of\\s+)?`, "u"),
    /** With no amount, a unit only when "of" follows ("bunch of cilantro"). */
    leadingUnitOf: new RegExp(`^${unit}\\s+of\\s+`, "u"),
    /** A size and the package word after it, at the end ("16 fl. oz. Bottle"). */
    sizedTrailingPackage: new RegExp(`${NOT_AFTER_NUMBER}${size}\\s*${packageWord}$`, "u"),
    sizeToken: new RegExp(`${NOT_AFTER_NUMBER}${size}`, "gu"),
    sizeWords: wordPattern(withPluralS(SIZE_WORDS)),
    descriptors: wordPattern(withPluralS(DESCRIPTORS)),
  };
}

let builtPatterns: ReturnType<typeof buildPatterns> | undefined;
const patterns = () => (builtPatterns ??= buildPatterns());

const TRAILING_PHRASE = /\s*(?:to taste|for serving|for garnish|as needed|optional)$/u;

/** Plurals that don't follow the rules below, and words that are already singular. */
const IRREGULAR_PLURALS: Readonly<Record<string, string>> = {
  tomatoes: "tomato",
  potatoes: "potato",
  mangoes: "mango",
  leaves: "leaf",
  halves: "half",
  loaves: "loaf",
  calves: "calf",
  cookies: "cookie",
  // -ie and -che words, which the -ies and -ches rules would cut short.
  chilies: "chili",
  chillies: "chili",
  cuties: "cutie",
  goodies: "goodie",
  hoagies: "hoagie",
  pierogies: "pierogi",
  quiches: "quiche",
  brioches: "brioche",
  ganaches: "ganache",
  brownies: "brownie",
  pies: "pie",
  smoothies: "smoothie",
  veggies: "veggie",
};
const UNCHANGED = ["oats", "grits", "hummus", "asparagus", "couscous", "molasses", "swiss", "greens"];

/**
 * One word made singular, as `normalizeItem` does the last word of a key
 * ("tomatoes" → "tomato", "berries" → "berry"). Words that aren't plain
 * letters ("80/20", "2%") are left as they are.
 */
export function singularize(word: string): string {
  if (UNCHANGED.includes(word) || !/^[\p{L}\p{M}'-]+$/u.test(word)) {
    return word;
  }
  if (Object.hasOwn(IRREGULAR_PLURALS, word)) {
    return IRREGULAR_PLURALS[word];
  }
  if (word.length <= 3 || !word.endsWith("s") || /(?:ss|us)$/.test(word)) {
    return word;
  }
  if (word.endsWith("ies")) {
    return `${word.slice(0, -3)}y`;
  }
  if (/(?:ss|x|zz|ch|sh)es$/.test(word)) {
    return word.slice(0, -2);
  }
  return word.slice(0, -1);
}

// Unicode vulgar fractions, with a space after a whole number: "1½" → "1 1/2".
const VULGAR_FRACTION = /(\d?)([\u00BC-\u00BE\u2150-\u215E])/gu;
const FRACTION_SLASH = /\u2044/g;
// A range's second number: "2-3 cloves", "1 to 2 tbsp".
const RANGE = /^((?:\d+\s+)?\d+(?:[./]\d+)?)\s*(?:-|–|to)\s*\d+(?:[./]\d+)?(?=\s|$)/u;
// What parseLeadingAmount takes as an amount: a number with a space or the
// end after it (not "2%" or "7-grain"), or "a"/"an".
const LEADING_AMOUNT = /^(?:(?:\d+\s+)?\d+\/\d+|\d*\.\d+|\d+)(?=\s|$)|^an?\s/u;
// A token of punctuation only, left by a range or a removed size ("-", "·").
const PUNCTUATION_TOKEN = /^[-–—.,;:/·•*|]+$/u;
// A bracket left after the parentheticals go ("tomatoes) diced").
const STRAY_BRACKET = /[()[\]]/g;
// A mark at the very end: "Nutella®" is named by its brand.
const TRAILING_MARKS = /[\s®™©]+$/u;
// Trimmed off the ends, keeping "%" and combining marks.
const EDGE_PUNCTUATION = /^[^\p{L}\p{N}\p{M}%]+|[^\p{L}\p{N}\p{M}%]+$/gu;

/** The first `length` UTF-16 units, without leaving half of a surrogate pair at the end. */
function sliceUnits(text: string, length: number): string {
  const result = text.slice(0, length);
  return /[\uD800-\uDBFF]$/.test(result) ? result.slice(0, -1) : result;
}

/** Cut to the cap, with no space or punctuation left at the end. */
function cut(text: string): string {
  return sliceUnits(text, NORMALIZED_INGREDIENT_NAME_MAX_LENGTH).replace(EDGE_PUNCTUATION, "");
}

// Inputs are capped well below this (a task title is 240 characters). The
// bound keeps the work linear for any string a caller passes.
const INPUT_MAX_LENGTH = 4 * NORMALIZED_INGREDIENT_NAME_MAX_LENGTH;

function normalizeOnce(text: string): string {
  // 1. Fractions, NFKC, lowercase, brand. NFKC turns ™ into the letters "TM",
  // so it becomes ® (which NFKC keeps) first: splitBrand treats them alike.
  let value = sliceUnits(text, INPUT_MAX_LENGTH)
    .replace(VULGAR_FRACTION, (_match, whole: string, fraction: string) => {
      const plain = fraction.normalize("NFKC").replace(FRACTION_SLASH, "/");
      return whole ? `${whole} ${plain}` : plain;
    })
    .replace(/™/g, "®")
    .normalize("NFKC")
    .replace(FRACTION_SLASH, "/");
  value = splitBrand(value.replace(TRAILING_MARKS, ""))
    .rest.replace(TRADEMARKS, "")
    .toLowerCase()
    .replace(/\s+&\s+/g, " and ");

  // 2. Parentheticals (an unclosed one runs to the end) and stray brackets,
  // what follows a comma, and trailing serving notes.
  value = value
    .replace(/\([^)]*\)?|\[[^\]]*\]?/g, " ")
    .replace(STRAY_BRACKET, " ")
    .split(",")[0]
    .trim()
    .replace(TRAILING_PHRASE, "");

  // 3. Sizes (a leading one counts as the amount, and a trailing one takes its
  // package word), then the leading amount, its descriptors and its unit.
  const p = patterns();
  value = value.replace(p.leadingSize, "1 ").replace(p.sizedTrailingPackage, "$1 ");
  value = value.replace(p.sizeToken, "$1 ").replace(p.sizeWords, "$1 ").replace(/\s+/g, " ").trim();
  value = value.replace(RANGE, "$1");
  if (LEADING_AMOUNT.test(value)) {
    // Every leading amount, so "2 3 eggs" doesn't keep a number for the next pass.
    do {
      value = parseLeadingAmount(value).rest.replace(p.leadingDescriptors, "").replace(p.leadingUnit, "").trimStart();
    } while (LEADING_AMOUNT.test(value));
  } else {
    value = value.replace(p.leadingUnitOf, "");
  }

  // 4. Descriptors.
  value = value.replace(p.descriptors, "$1 ");

  // 5–6. Tidy, singularize the last word, alias. (7, the length cap, is normalizeItem's.)
  const words = value
    .split(/\s+/)
    .filter((word) => word && !PUNCTUATION_TOKEN.test(word))
    .join(" ")
    .replace(EDGE_PUNCTUATION, "")
    .split(" ");
  const last = words.length - 1;
  words[last] = singularize(words[last]);
  const key = words.join(" ").replace(EDGE_PUNCTUATION, "");
  // Own keys only: "constructor" is a task title, not Object.prototype's.
  return Object.hasOwn(ITEM_ALIASES, key) ? ITEM_ALIASES[key] : key;
}

/**
 * The item a line names: lowercase and singular, with no quantity, size,
 * packaging, brand or preparation. `""` means the line names no item ("2
 * lbs"). Idempotent: a key normalizes to itself. At most
 * `NORMALIZED_INGREDIENT_NAME_MAX_LENGTH` long: NFKC can lengthen text a lot
 * (one character can become 18), and generation's request limits assume this
 * bound.
 */
export function normalizeItem(text: string): string {
  const key = normalizeOnce(text);
  if (key.length <= NORMALIZED_INGREDIENT_NAME_MAX_LENGTH) {
    return key;
  }
  // A cut can leave a plural or a package word at the new end; one more pass
  // settles it, so the result is still its own key.
  return cut(normalizeOnce(cut(key)));
}

/**
 * The item key of a grocery line or a Groceries task: `normalizeItem(name)`,
 * or, for a name that names no item ("2 lbs"), the name trimmed and
 * lowercased, so it never merges with another line. Generation merges recipe
 * lines by it (Phase 4 T3), and the ledger keys a Groceries task's purchase by
 * it. The user's own merges (`itemSettings.mergeInto`) apply on top.
 */
export function groceryItemKey(name: string): string {
  return normalizeItem(name) || name.trim().toLowerCase();
}
