import { z } from "zod";

export const ingredientSchema = z.object({
  id: z.string(),
  recipeId: z.string(),
  name: z.string().min(1).max(120),
  quantity: z.number().positive(),
  unit: z.string().min(1).max(40),
  bestStore: z.string().min(1).max(120).nullable(),
  storeQuantity: z.string().min(1).max(120),
});

export const ingredientInputSchema = z.object({
  name: z.string().min(1).max(120),
  quantity: z.number().positive(),
  unit: z.string().min(1).max(40),
  bestStore: z.string().min(1).max(120).nullable(),
  storeQuantity: z.string().min(1).max(120),
});

export const recipeSchema = z.object({
  id: z.string(),
  name: z.string().min(1).max(160),
  servings: z.number().int().positive(),
  instructions: z.array(z.string().min(1).max(2000)).max(100),
  ingredients: z.array(ingredientSchema).max(100),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export const createRecipeRequestSchema = z.object({
  name: z.string().min(1).max(160),
  servings: z.number().int().positive(),
  instructions: z.array(z.string().min(1).max(2000)).max(100),
  ingredients: z.array(ingredientInputSchema).max(100),
});

export const updateRecipeRequestSchema = z.object({
  name: z.string().min(1).max(160).optional(),
  servings: z.number().int().positive().optional(),
  instructions: z.array(z.string().min(1).max(2000)).max(100).optional(),
  ingredients: z.array(ingredientInputSchema).max(100).optional(),
});

export const listRecipesResponseSchema = z.object({
  recipes: z.array(recipeSchema),
});

export type Ingredient = z.infer<typeof ingredientSchema>;
export type IngredientInput = z.infer<typeof ingredientInputSchema>;
export type Recipe = z.infer<typeof recipeSchema>;
export type CreateRecipeRequest = z.infer<typeof createRecipeRequestSchema>;
export type UpdateRecipeRequest = z.infer<typeof updateRecipeRequestSchema>;
export type ListRecipesResponse = z.infer<typeof listRecipesResponseSchema>;