/**
 * The preference profile (Phase 4 T5, roadmap 4c): product-type rules and
 * shopping defaults, which Phase 6's suggestions and Phase 7's cart builder
 * read. The validation lives here so the Preferences screen (T8) shows the
 * same errors the API gives. The plain-language text of a rule is
 * `describeRule`, in describe-rule.ts.
 *
 * Its own module, imported as `@todo-app/shared/profile` and not from the
 * package index: its schemas are built when the module loads, which keeps
 * them (and, through the rule schema, `normalizeItem` and `PRODUCT_TYPES`) in
 * any bundle that imports the index. Only the backend and the lazy Preferences screen need it.
 */
import { z } from "zod";

import { taskTitleKey, TITLE_KEY_MAX_LENGTH } from "./cadence";
import { normalizeItem } from "./items";
import { krogerLocationIdSchema } from "./kroger";
import { NEVER_SUGGEST_MAX, neverSuggestEntrySchema } from "./never-suggest";
import { PRODUCT_TYPE_KEY_MAX_LENGTH } from "./product-type-key";
import { PRODUCT_TAGS, productTagLabel, type ProductTag } from "./product-tags";
import { PRODUCT_TYPES } from "./product-types";

export { PRODUCT_TAGS, productTagLabel, type ProductTag } from "./product-tags";

export const productTagSchema = z.enum(PRODUCT_TAGS.map((tag) => tag.key) as [ProductTag, ...ProductTag[]]);

/** Which kind of product to pick when nothing else decides: null is no preference (the cheapest). */
export const QUALITY_TIERS = [
  { key: "storeBrand", label: "Store brand" },
  { key: "nameBrand", label: "Name brand" },
  { key: "organic", label: "Organic" },
] as const;

export type QualityTier = (typeof QUALITY_TIERS)[number]["key"];

export const qualityTierSchema = z.enum(QUALITY_TIERS.map((tier) => tier.key) as [QualityTier, ...QualityTier[]]);

/** The product type key of the rule for every product. */
export const ALL_PRODUCTS = "*";
export { PRODUCT_TYPE_KEY_MAX_LENGTH };
export const BRAND_MAX_LENGTH = 60;
export const PRODUCT_TYPE_RULES_MAX = 100;
export const SERVINGS_MIN = 1;
export const SERVINGS_MAX = 20;
export const TIME_BUDGET_MIN_MINUTES = 5;
export const TIME_BUDGET_MAX_MINUTES = 240;
/** The most task titles a profile keeps as "don't ask again" (T10); the oldest go first. */
export const RECURRENCE_DISMISSALS_MAX = 500;

const TAGS_MAX = PRODUCT_TAGS.length;
const BRANDS_MAX = 20;

const brandSchema = z.string().trim().min(1).max(BRAND_MAX_LENGTH);

type RuleFields = {
  productTypeKey: string;
  require: ProductTag[];
  preferTags: ProductTag[];
  preferBrands: string[];
  avoidTags: ProductTag[];
  avoidBrands: string[];
  qualityTier: QualityTier | null;
};

/** `brands` without case-insensitive repeats, each kept as first typed. */
function uniqueBrands(brands: string[]): string[] {
  const seen = new Set<string>();
  return brands.filter((brand) => {
    const key = brand.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

let listedTypeKeys: Map<string, string> | undefined;

/** The listed type that `itemKey` names by its key or its label ("fish and seafood" is `seafood`). */
function listedTypeKey(itemKey: string): string | undefined {
  listedTypeKeys ??= new Map(
    PRODUCT_TYPES.flatMap((type) => [
      [type.key, type.key],
      [normalizeItem(type.label), type.key],
    ]),
  );
  return listedTypeKeys.get(itemKey);
}

/**
 * A typed product type as a rule stores it: `"*"` for all products; a listed
 * type's key when the text is that type's key or label ("Pastas" is `pasta`,
 * "Fish and seafood" is `seafood`), so it matches `productTypeKeyFor`; else
 * the item key, a type of the user's own ("Hot sauce" is `hot sauce`). `""`
 * when the text names no type.
 */
export function normalizeProductTypeKey(text: string): string {
  if (text.trim() === ALL_PRODUCTS) {
    return ALL_PRODUCTS;
  }
  const key = normalizeItem(text);
  return listedTypeKey(key) ?? key;
}

/** The checks every rule passes, stored or sent: one place, so the screen and the API agree. */
function checkRule(rule: RuleFields, ctx: z.RefinementCtx): void {
  if (!rule.productTypeKey) {
    ctx.addIssue({ code: "custom", path: ["productTypeKey"], message: "Name a product type" });
  } else if (rule.productTypeKey.length > PRODUCT_TYPE_KEY_MAX_LENGTH) {
    ctx.addIssue({ code: "custom", path: ["productTypeKey"], message: "That product type is too long" });
  }

  const wanted = new Set([...rule.require, ...rule.preferTags]);
  for (const tag of rule.avoidTags) {
    if (wanted.has(tag)) {
      ctx.addIssue({
        code: "custom",
        path: ["avoidTags"],
        message: `${capitalize(productTagLabel(tag))} can't be both wanted and avoided`,
      });
    }
  }

  const preferred = new Set(rule.preferBrands.map((brand) => brand.toLowerCase()));
  for (const brand of rule.avoidBrands) {
    if (preferred.has(brand.toLowerCase())) {
      ctx.addIssue({
        code: "custom",
        path: ["avoidBrands"],
        message: `${brand} can't be both preferred and avoided`,
      });
    }
  }

  if (rule.productTypeKey === ALL_PRODUCTS && rule.qualityTier !== null) {
    ctx.addIssue({
      code: "custom",
      path: ["qualityTier"],
      message: "Set the quality tier for all products under Shopping defaults",
    });
  }

  const setsSomething =
    rule.require.length +
      rule.preferTags.length +
      rule.preferBrands.length +
      rule.avoidTags.length +
      rule.avoidBrands.length >
      0 || rule.qualityTier !== null;
  if (!setsSomething) {
    ctx.addIssue({ code: "custom", path: [], message: "Choose at least one thing for this rule to do" });
  }
}

/** One rule per product type. */
function checkUniqueTypes(rules: Array<Pick<RuleFields, "productTypeKey">>, ctx: z.RefinementCtx): void {
  const seen = new Set<string>();
  rules.forEach((rule, index) => {
    if (seen.has(rule.productTypeKey)) {
      ctx.addIssue({
        code: "custom",
        path: [index, "productTypeKey"],
        message: "There's already a rule for this product type",
      });
    }
    seen.add(rule.productTypeKey);
  });
}

/**
 * A rule for one product type ("pasta"), or for every product (`"*"`), as it
 * is stored and sent back: normalized and checked.
 * - `require` ("always"): only products with every tag are picked.
 * - `preferTags`, `preferBrands` ("prefer"): ranked higher.
 * - `avoidTags`, `avoidBrands` ("avoid"): never picked automatically.
 * - `qualityTier`: overrides `defaultQualityTier` for this type.
 */
export const productTypeRuleSchema = z
  .object({
    productTypeKey: z.string().min(1).max(PRODUCT_TYPE_KEY_MAX_LENGTH),
    require: z.array(productTagSchema).max(TAGS_MAX),
    preferTags: z.array(productTagSchema).max(TAGS_MAX),
    preferBrands: z.array(brandSchema).max(BRANDS_MAX),
    avoidTags: z.array(productTagSchema).max(TAGS_MAX),
    avoidBrands: z.array(brandSchema).max(BRANDS_MAX),
    qualityTier: qualityTierSchema.nullable(),
  })
  .superRefine(checkRule);

const tagListInput = z
  .array(productTagSchema)
  .max(TAGS_MAX)
  .default([])
  .transform((tags) => [...new Set(tags)]);
const brandListInput = z.array(brandSchema).max(BRANDS_MAX).default([]).transform(uniqueBrands);

/**
 * A rule as a request sends it. The product type is typed text ("Pastas",
 * or "*"), normalized here, and its length is checked once normalized (by
 * `checkRule`; `normalizeItem` bounds the work on long text); tags lose repeats, and brands are trimmed and
 * lose case-insensitive repeats, keeping the case they were typed in. Lists
 * left out are empty.
 */
export const productTypeRuleInputSchema = z
  .object({
    productTypeKey: z.string().transform(normalizeProductTypeKey),
    require: tagListInput,
    preferTags: tagListInput,
    preferBrands: brandListInput,
    avoidTags: tagListInput,
    avoidBrands: brandListInput,
    qualityTier: qualityTierSchema.nullable().default(null),
  })
  .superRefine(checkRule);

/** A learned like or dislike. Phase 6 writes them; Phase 4 stores none. */
export const weightedSchema = z.object({
  key: z.string().min(1).max(120),
  weight: z.number(),
});

const weightedListSchema = z.array(weightedSchema).max(500);

export const likesSchema = z.object({
  ingredients: weightedListSchema,
  cuisines: weightedListSchema,
  proteins: weightedListSchema,
});

/** A whole number in `min`–`max`, with one message for anything else, as the screen shows it. */
const wholeNumberIn = (min: number, max: number, message: string) =>
  z.number({ error: message }).int(message).min(min, message).max(max, message);

const servingsDefaultSchema = wholeNumberIn(
  SERVINGS_MIN,
  SERVINGS_MAX,
  `Enter a whole number from ${SERVINGS_MIN} to ${SERVINGS_MAX}`,
).nullable();
const weeknightTimeBudgetSchema = wholeNumberIn(
  TIME_BUDGET_MIN_MINUTES,
  TIME_BUDGET_MAX_MINUTES,
  `Enter a whole number of minutes from ${TIME_BUDGET_MIN_MINUTES} to ${TIME_BUDGET_MAX_MINUTES}`,
).nullable();
/** The rules list's cap, as the screen and the API both say it. */
const RULES_MAX_MESSAGE = `You can have up to ${PRODUCT_TYPE_RULES_MAX} rules. Remove one to add another.`;

export const profileSchema = z.object({
  productTypeRules: z.array(productTypeRuleSchema).max(PRODUCT_TYPE_RULES_MAX).superRefine(checkUniqueTypes),
  /** Null: no preference (Phase 7 picks the cheapest). */
  defaultQualityTier: qualityTierSchema.nullable(),
  /** Stored now; Phase 6's suggestions read it. */
  servingsDefault: servingsDefaultSchema,
  /** Stored now; Phase 6's suggestions read it. */
  weeknightTimeBudgetMinutes: weeknightTimeBudgetSchema,
  /** Learned by Phase 6. Not writable through the API. */
  likes: likesSchema,
  dislikes: weightedListSchema,
  /**
   * The task title keys (taskTitleKey) the user said never to suggest
   * repeating, oldest first. Not writable through PATCH: each is added by
   * `POST /api/profile/recurrence-dismissals`.
   */
  recurrenceDismissals: z.array(z.string().min(1).max(TITLE_KEY_MAX_LENGTH)).max(RECURRENCE_DISMISSALS_MAX),
  /**
   * The Kroger store the user chose (Phase 5 T3): its `locationId` and
   * nothing else about it. Null when none is chosen. Not writable through
   * PATCH: only `PUT` and `DELETE /api/kroger/store` set it, after checking
   * the id with Kroger. Defaults to null so a profile the service worker
   * cached before this field existed still parses offline.
   */
  krogerLocationId: krogerLocationIdSchema.nullable().default(null),
  /**
   * The user said they don't shop at Kroger: the screens hide every Kroger
   * feature and stop asking them to choose a store, and an item with no store
   * is bought at their usual store rather than Kroger. False (the default)
   * with no store chosen is undecided, and Meal planning asks. Defaults to
   * false so a profile stored or cached before this field existed still parses.
   */
  krogerOptOut: z.boolean().default(false),
  /**
   * Ingredients and cuisines never to put in a meal idea (Phase 6 T6), oldest
   * first. Not writable through PATCH: each is added by the ideas' "Not for
   * me" feedback with `never`. Defaults to empty so a profile cached before
   * this field existed still parses.
   */
  neverSuggest: z.array(neverSuggestEntrySchema).max(NEVER_SUGGEST_MAX).default([]),
  /** Null until the profile is first saved. */
  updatedAt: z.string().datetime().nullable(),
});

/** "Don't ask again" for a repeat suggestion: the task's title key, normalized again here. */
export const recurrenceDismissalRequestSchema = z.strictObject({
  titleKey: z.string().max(TITLE_KEY_MAX_LENGTH).transform(taskTitleKey).pipe(z.string().min(1, "Enter a title")),
});

/**
 * The editable fields, each optional: the ones sent are saved, the rest kept.
 * `productTypeRules` replaces the whole list. Strict, so `likes` and
 * `dislikes` (or any other field) are a 400.
 */
export const updateProfileRequestSchema = z.strictObject({
  productTypeRules: z
    .array(productTypeRuleInputSchema)
    .max(PRODUCT_TYPE_RULES_MAX, RULES_MAX_MESSAGE)
    .superRefine(checkUniqueTypes)
    .optional(),
  defaultQualityTier: qualityTierSchema.nullable().optional(),
  servingsDefault: servingsDefaultSchema.optional(),
  weeknightTimeBudgetMinutes: weeknightTimeBudgetSchema.optional(),
  krogerOptOut: z.boolean().optional(),
});

export type Weighted = z.infer<typeof weightedSchema>;
export type Likes = z.infer<typeof likesSchema>;
export type ProductTypeRule = z.infer<typeof productTypeRuleSchema>;
export type ProductTypeRuleInput = z.input<typeof productTypeRuleInputSchema>;
export type Profile = z.infer<typeof profileSchema>;
export type UpdateProfileRequest = z.input<typeof updateProfileRequestSchema>;
/** A profile request as the server reads it: normalized, with a rule's missing lists filled in. */
export type ProfileUpdate = z.output<typeof updateProfileRequestSchema>;

/** The profile of a user who has saved nothing. */
export function emptyProfile(): Profile {
  return {
    productTypeRules: [],
    defaultQualityTier: null,
    servingsDefault: null,
    weeknightTimeBudgetMinutes: null,
    likes: { ingredients: [], cuisines: [], proteins: [] },
    dislikes: [],
    recurrenceDismissals: [],
    krogerLocationId: null,
    krogerOptOut: false,
    neverSuggest: [],
    updatedAt: null,
  };
}

/** What applies to one product type once the all-products rule is merged in. */
export type EffectiveRule = Omit<ProductTypeRule, "productTypeKey" | "qualityTier"> & {
  qualityTier: QualityTier | null;
};

/** `first` then `second`, each brand once (compared case-insensitively). */
function unionBrands(first: string[], second: string[]): string[] {
  return uniqueBrands([...first, ...second]);
}

/**
 * The rule for `productTypeKey` (null for an item with no known type) with the
 * all-products rule merged in:
 * - Tag and brand lists are unions, the all-products rule's entries first.
 * - Where the two disagree, the type's rule wins, because it is the more
 *   specific: a tag or brand the type wants (requires or prefers) leaves the
 *   all-products avoid list, and one the type avoids leaves its require and
 *   prefer lists.
 * - `qualityTier` is the type's, else `defaultQualityTier`.
 */
export function effectiveRule(
  profile: Pick<Profile, "productTypeRules" | "defaultQualityTier">,
  productTypeKey: string | null,
): EffectiveRule {
  const none: ProductTypeRule = {
    productTypeKey: "",
    require: [],
    preferTags: [],
    preferBrands: [],
    avoidTags: [],
    avoidBrands: [],
    qualityTier: null,
  };
  const all = profile.productTypeRules.find((rule) => rule.productTypeKey === ALL_PRODUCTS) ?? none;
  const own =
    (productTypeKey !== null &&
      productTypeKey !== ALL_PRODUCTS &&
      profile.productTypeRules.find((rule) => rule.productTypeKey === productTypeKey)) ||
    none;

  const ownWantedTags = new Set([...own.require, ...own.preferTags]);
  const ownAvoidedTags = new Set(own.avoidTags);
  const ownPreferredBrands = new Set(own.preferBrands.map((brand) => brand.toLowerCase()));
  const ownAvoidedBrands = new Set(own.avoidBrands.map((brand) => brand.toLowerCase()));
  const unionTags = (first: ProductTag[], second: ProductTag[]) => [...new Set([...first, ...second])];

  return {
    require: unionTags(
      all.require.filter((tag) => !ownAvoidedTags.has(tag)),
      own.require,
    ),
    preferTags: unionTags(
      all.preferTags.filter((tag) => !ownAvoidedTags.has(tag)),
      own.preferTags,
    ),
    preferBrands: unionBrands(
      all.preferBrands.filter((brand) => !ownAvoidedBrands.has(brand.toLowerCase())),
      own.preferBrands,
    ),
    avoidTags: unionTags(
      all.avoidTags.filter((tag) => !ownWantedTags.has(tag)),
      own.avoidTags,
    ),
    avoidBrands: unionBrands(
      all.avoidBrands.filter((brand) => !ownPreferredBrands.has(brand.toLowerCase())),
      own.avoidBrands,
    ),
    qualityTier: own.qualityTier ?? profile.defaultQualityTier,
  };
}
