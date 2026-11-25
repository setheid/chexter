import { z } from "zod";

export const INGREDIENT_NAME_MAX_LENGTH = 120;
export const STORE_QUANTITY_MAX_LENGTH = 120;

export const mealSlotSchema = z.enum(["breakfast", "lunch", "dinner"]);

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
  // Always null, and read by nothing: where an item is bought is the item's
  // own setting (Phase 4 T13). Sent only because a page loaded before T13
  // requires it to read a recipe. Removed in the next task to ship (T9).
  bestStore: z.null().optional(),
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

export const recipeSchema = z.object({
  id: z.string(),
  name: z.string().min(1).max(160),
  servings: z.number().int().positive(),
  instructions: z.array(z.string().min(1).max(2000)).max(100),
  ingredients: z.array(ingredientSchema).max(100),
  slot: mealSlotSchema.nullable().describe("Suggested meal type for the card tag; null when not categorized."),
  color: z.string(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export const createRecipeRequestSchema = z.object({
  name: z.string().min(1).max(160),
  servings: z.number().int().positive(),
  instructions: z.array(z.string().min(1).max(2000)).max(100),
  ingredients: z.array(ingredientInputSchema).max(100),
  slot: mealSlotSchema.nullable().optional(),
});

export const updateRecipeRequestSchema = z.object({
  name: z.string().min(1).max(160).optional(),
  servings: z.number().int().positive().optional(),
  instructions: z.array(z.string().min(1).max(2000)).max(100).optional(),
  ingredients: z.array(ingredientInputSchema).max(100).optional(),
  slot: mealSlotSchema.nullable().optional(),
});

export const listRecipesResponseSchema = z.object({
  recipes: z.array(recipeSchema),
});

export type MealSlot = z.infer<typeof mealSlotSchema>;
export type Ingredient = z.infer<typeof ingredientSchema>;
export type IngredientInput = z.infer<typeof ingredientInputSchema>;
export type Recipe = z.infer<typeof recipeSchema>;
export type CreateRecipeRequest = z.infer<typeof createRecipeRequestSchema>;
export type UpdateRecipeRequest = z.infer<typeof updateRecipeRequestSchema>;
export type ListRecipesResponse = z.infer<typeof listRecipesResponseSchema>;
