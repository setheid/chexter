import { z } from "zod";

import { mealSlotSchema } from "./recipes";
import { todoSchema } from "./todos";

export const mealPlanDaySchema = z.enum(["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]);

export const mealPlanEntrySchema = z.object({
  id: z.string(),
  recipeId: z.string(),
  weekOf: z.string().datetime(),
  dayOfWeek: mealPlanDaySchema,
  slot: mealSlotSchema,
  servingsPlanned: z.number().int().positive(),
  // Whether this meal feeds the shopping-list preview; toggled on the
  // Shopping List tab. Generating only ever reads meals where this is true.
  include: z.boolean(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export const createMealPlanEntryRequestSchema = z.object({
  recipeId: z.string(),
  weekOf: z.string().datetime(),
  dayOfWeek: mealPlanDaySchema,
  slot: mealSlotSchema,
  servingsPlanned: z.number().int().positive(),
  include: z.boolean().optional(),
});

export const updateMealPlanEntryRequestSchema = z.object({
  recipeId: z.string().optional(),
  weekOf: z.string().datetime().optional(),
  dayOfWeek: mealPlanDaySchema.optional(),
  slot: mealSlotSchema.optional(),
  servingsPlanned: z.number().int().positive().optional(),
  include: z.boolean().optional(),
});

export const listMealPlanEntriesResponseSchema = z.object({
  entries: z.array(mealPlanEntrySchema),
});

export const generateShoppingListRequestSchema = z.object({
  weekOf: z.string().datetime(),
  // Ingredients the user ignored on the pending-list preview, keyed by
  // normalized name, plus any manual quantity overrides they typed in.
  excludedIngredientNames: z.array(z.string()).optional(),
  ingredientQuantityOverrides: z.record(z.string(), z.string()).optional(),
});

/**
 * The Groceries bucket (its name as the user last set it) and the list this
 * generate wrote: one task per line, sorted by title. Earlier runs' tasks
 * still in the bucket aren't included.
 */
export const generateShoppingListResponseSchema = z.object({
  bucketId: z.string(),
  bucketName: z.string(),
  todos: z.array(todoSchema),
});

export type MealPlanDay = z.infer<typeof mealPlanDaySchema>;
export type MealPlanEntry = z.infer<typeof mealPlanEntrySchema>;
export type CreateMealPlanEntryRequest = z.infer<typeof createMealPlanEntryRequestSchema>;
export type UpdateMealPlanEntryRequest = z.infer<typeof updateMealPlanEntryRequestSchema>;
export type ListMealPlanEntriesResponse = z.infer<typeof listMealPlanEntriesResponseSchema>;
export type GenerateShoppingListRequest = z.infer<typeof generateShoppingListRequestSchema>;
export type GenerateShoppingListResponse = z.infer<typeof generateShoppingListResponseSchema>;
