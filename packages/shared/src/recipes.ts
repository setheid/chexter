import { z } from "zod";

import { cuisineSchema } from "./cuisines";
import { objectIdSchema } from "./ids";

export const INGREDIENT_NAME_MAX_LENGTH = 120;
export const RECIPE_NAME_MAX_LENGTH = 160;
export const STORE_QUANTITY_MAX_LENGTH = 120;
/**
 * The most servings a new recipe makes. Above the profile's default
 * (SERVINGS_MAX) because a batch recipe can make dozens. Records saved before
 * this cap can hold more, so an edit goes by servingsCeiling instead, and
 * stored recipes and entries are read whatever they hold.
 */
export const RECIPE_SERVINGS_MAX = 100;

/**
 * The most servings an edit may set: RECIPE_SERVINGS_MAX, or more where a
 * saved value already is (`saved`: the record's own servings, and for a meal
 * plan entry its recipe's). A count above the cap can be kept or lowered,
 * never raised, and a plan can always ask for what its recipe makes. The
 * request schemas can't know saved values, so the server checks this, and
 * the app's steppers stop at it.
 */
export function servingsCeiling(...saved: Array<number | null | undefined>): number {
  return Math.max(RECIPE_SERVINGS_MAX, ...saved.map((servings) => servings ?? 0));
}

/** Why the server refused servings past servingsCeiling(...), on the field. */
export function servingsCeilingMessage(ceiling: number): string {
  return `At most ${ceiling} servings`;
}

/** A meal plan's rows: the meals of a day. */
export const mealSlotSchema = z.enum(["breakfast", "lunch", "dinner"]);

/**
 * A recipe's type: the meal it's for, or a course that goes with one. A side
 * or dessert is planned into a meal's slot, alongside the main, so the plan's
 * rows stay the meals.
 */
export const recipeTypeSchema = z.enum(["breakfast", "lunch", "dinner", "side", "dessert"]);

// Per PRD §2: recipe accent color is assigned deterministically from the
// recipe id so it stays stable across sessions and both surfaces.
export const RECIPE_COLOR_PALETTE = [
  "#FF6B3D",
  "#FF3D8B",
  "#3D6BFF",
  "#00B36B",
  "#9B5CFF",
  "#FF9F1C",
  "#00B8C4",
  "#E84855",
];

export function colorForRecipeId(id: string): string {
  let hash = 0;
  for (let i = 0; i < id.length; i++) {
    hash = (hash * 31 + id.charCodeAt(i)) >>> 0;
  }
  return RECIPE_COLOR_PALETTE[hash % RECIPE_COLOR_PALETTE.length];
}

export const ingredientSchema = z.object({
  id: z.string(),
  recipeId: z.string(),
  name: z.string().min(1).max(INGREDIENT_NAME_MAX_LENGTH),
  quantity: z.string().min(1).max(60).describe('Cooking amount shown in the recipe, e.g. "8 thighs", "1/2 cup".'),
  storeQuantity: z
    .string()
    .min(1)
    .max(STORE_QUANTITY_MAX_LENGTH)
    .describe('How you buy it, e.g. "2 lbs", "1 block". Drives the shopping list.'),
  // Pantry staple (spices, oil, milk): the shopping list caps this at the
  // largest single-recipe request instead of summing across recipes.
  bulk: z.boolean(),
});

export const ingredientInputSchema = z.object({
  name: z.string().min(1).max(INGREDIENT_NAME_MAX_LENGTH),
  quantity: z.string().min(1).max(60),
  storeQuantity: z.string().min(1).max(STORE_QUANTITY_MAX_LENGTH),
  bulk: z.boolean().optional(),
});

/**
 * Who set a recipe's cuisine (Phase 6 T3): the extraction model, or the user
 * in the editor. The model never replaces one the user set, a cleared one
 * included.
 */
export const CUISINE_SOURCES = ["model", "user"] as const;
export type CuisineSource = (typeof CUISINE_SOURCES)[number];

export const recipeSchema = z.object({
  id: z.string(),
  name: z.string().min(1).max(RECIPE_NAME_MAX_LENGTH),
  servings: z.number().int().positive(),
  instructions: z.array(z.string().min(1).max(2000)).max(100),
  ingredients: z.array(ingredientSchema).max(100),
  slot: recipeTypeSchema
    .nullable()
    .describe("The recipe's type for its card tag (a meal, a side or a dessert); null when not set."),
  // Plain strings, so a cuisine or a source added later can't break an older tab: the list is parsed whole, and
  // one recipe it can't read would fail them all. Both default for an answer cached before T3.
  // The cuisine's key (`CUISINE_KEYS`); null when not set.
  cuisine: z.string().nullable().default(null),
  // Who set it (`CUISINE_SOURCES`); null when not set.
  cuisineSource: z.string().nullable().default(null),
  color: z.string(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

/** Which idea, in which batch (Phase 6 T6): a recipe's `fromIdea`, and the ideas' feedback route's params. */
export const ideaRefSchema = z.strictObject({
  batchId: objectIdSchema,
  ideaId: z.string().min(1).max(64),
});

export type IdeaRef = z.infer<typeof ideaRefSchema>;

export const createRecipeRequestSchema = z.object({
  name: z.string().min(1).max(RECIPE_NAME_MAX_LENGTH),
  servings: z.number().int().positive().max(RECIPE_SERVINGS_MAX, servingsCeilingMessage(RECIPE_SERVINGS_MAX)),
  instructions: z.array(z.string().min(1).max(2000)).max(100),
  ingredients: z.array(ingredientInputSchema).max(100),
  slot: recipeTypeSchema.nullable().optional(),
  /** Sent only when the user chose one (null for none): it's theirs, and the model leaves it. Absent, the model tags it. */
  cuisine: cuisineSchema.nullable().optional(),
  /** The meal idea this recipe is saved from (T6): the batch records which recipe it became. */
  fromIdea: ideaRefSchema.optional(),
});

export const updateRecipeRequestSchema = z.object({
  name: z.string().min(1).max(RECIPE_NAME_MAX_LENGTH).optional(),
  /** At most servingsCeiling(the recipe's servings), which the server checks. */
  servings: z.number().int().positive().optional(),
  instructions: z.array(z.string().min(1).max(2000)).max(100).optional(),
  ingredients: z.array(ingredientInputSchema).max(100).optional(),
  slot: recipeTypeSchema.nullable().optional(),
  /** As on create: sent only when the user changed it, which makes it theirs. */
  cuisine: cuisineSchema.nullable().optional(),
});

export const listRecipesResponseSchema = z.object({
  recipes: z.array(recipeSchema),
});

export type MealSlot = z.infer<typeof mealSlotSchema>;
export type RecipeType = z.infer<typeof recipeTypeSchema>;
export type Ingredient = z.infer<typeof ingredientSchema>;
export type IngredientInput = z.infer<typeof ingredientInputSchema>;
export type Recipe = z.infer<typeof recipeSchema>;
export type CreateRecipeRequest = z.infer<typeof createRecipeRequestSchema>;
export type UpdateRecipeRequest = z.infer<typeof updateRecipeRequestSchema>;
export type ListRecipesResponse = z.infer<typeof listRecipesResponseSchema>;
