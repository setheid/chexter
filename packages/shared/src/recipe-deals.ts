/**
 * What `GET /api/recipe-deals` answers (Phase 5 T6 fills it; T7 shows it):
 * the user's recipes ranked by their main ingredients on sale at their store,
 * and the deals behind each mark.
 *
 * Its own module, imported as `@todo-app/shared/recipe-deals` (and
 * re-exported by `@todo-app/shared/deals`), so the Meal planning chunk can
 * check an answer without loading the deal math, the item map or the
 * profile's schemas.
 */
import { z } from "zod";

import { daySchema } from "./calendar";
import { PRODUCT_TAGS, type ProductTag } from "./product-tags";

/**
 * Whether a deal shows its regular price beside the sale price. True until
 * C2 finds the API's promo isn't the card price (outcome C, applied by T8);
 * false makes the server send `regularPrice: null`. Detection and ranking use
 * the discount either way.
 */
export const SHOW_SAVINGS = true;

/** How many recipes "Good this week" shows, from the top of the ranking. */
export const GOOD_THIS_WEEK_MAX = 4;

/**
 * The message of the 409 sent when the user turned Kroger off. The app tells
 * it apart from the other 409 (no store chosen) by it.
 */
export const KROGER_TURNED_OFF_MESSAGE = "Kroger is turned off in your preferences";

const productTagKeySchema = z.enum(PRODUCT_TAGS.map((tag) => tag.key) as [ProductTag, ...ProductTag[]]);

/**
 * One product on sale for an ingredient. `brand`, `description`, `size` and
 * both prices are Kroger's values unchanged, shown as they are (never
 * shortened or reworded). There's no percentage: the app shows Kroger's
 * prices, not a figure of its own.
 */
export const dealSchema = z.object({
  productId: z.string().min(1),
  brand: z.string().nullable(),
  description: z.string(),
  size: z.string().nullable(),
  soldBy: z.string().nullable(),
  promoPrice: z.number().positive(),
  /** Null unless savings are shown (`SHOW_SAVINGS`). */
  regularPrice: z.number().positive().nullable(),
  /** The last day of the sale in the store's time zone; null when Kroger states no end. */
  endsDay: daySchema.nullable(),
  /** What the product is labeled, as our tags. Absent means unknown, never "isn't". */
  tags: z.array(productTagKeySchema),
  /** Plain-language reasons and cautions ("Your usual", "Low stock"), in the order to show them. */
  notes: z.array(z.string()),
  /** The user has bought this product before as this item. */
  usual: z.boolean(),
  stockLevel: z.string().nullable(),
});

export type Deal = z.infer<typeof dealSchema>;

export const recipeOnSaleSchema = z.object({
  recipeId: z.string().min(1),
  /** The recipe version these marks were computed from: marks show only while it matches. */
  updatedAt: z.iso.datetime(),
  /** The recipe's ingredients on sale, by id, with the item whose deals mark each. */
  onSale: z.array(z.object({ ingredientId: z.string().min(1), itemKey: z.string().min(1) })).min(1),
  /** How many items in `onSale`: a recipe that lists onion twice has one on sale. The chip's number. */
  onSaleCount: z.number().int().min(1),
  /** How many of the recipe's items count as main ones, unknown ones included; each item once. */
  mainCount: z.number().int().min(1),
});

export type RecipeOnSale = z.infer<typeof recipeOnSaleSchema>;

export const recipeDealsResponseSchema = z.object({
  /** The store's name as Kroger returns it. */
  store: z.object({ name: z.string() }),
  /** When the prices were read: the oldest cached search used. */
  checkedAt: z.iso.datetime(),
  /**
   * Some of the recipes' searches didn't finish (time limit, budget or
   * Kroger's rate limit). The ideas' extra searches aren't counted here or in
   * the two counts below: their marks are a best effort.
   */
  partial: z.boolean(),
  termsChecked: z.number().int().min(0),
  termsSkipped: z.number().int().min(0),
  showSavings: z.boolean(),
  /** Ranked best first; only recipes with something on sale. */
  recipes: z.array(recipeOnSaleSchema),
  /**
   * The current batch's meal ideas with something on sale (Phase 6 T6), ranked
   * as recipes are: `recipeId` is the idea's id, `updatedAt` its batch's
   * `createdAt`, and each `ingredientId` the line's place in the idea ("0").
   * Ideas passed on are left out. Empty while the model is off, and for an
   * answer cached before ideas existed.
   */
  ideas: z.array(recipeOnSaleSchema).default([]),
  /**
   * By item key; only items with a deal, each item's best first. An object
   * with a catchall, not `z.record`: the same shape, and the frontend's
   * other schemas already load what it needs, while `z.record` adds 1.1 kB
   * to the Zod chunk the app's entry loads (Phase 5 T7).
   */
  deals: z.object({}).catchall(z.array(dealSchema).min(1)),
});

export type RecipeDealsResponse = z.infer<typeof recipeDealsResponseSchema>;
