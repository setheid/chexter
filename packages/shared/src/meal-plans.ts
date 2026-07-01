import { z } from "zod";

import { todoSchema } from "./todos";

export const mealPlanDaySchema = z.enum(["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]);

export const mealPlanEntrySchema = z.object({
  id: z.string(),
  recipeId: z.string(),
  weekOf: z.string().datetime(),
  dayOfWeek: mealPlanDaySchema,
  servingsPlanned: z.number().int().positive(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export const createMealPlanEntryRequestSchema = z.object({
  recipeId: z.string(),
  weekOf: z.string().datetime(),
  dayOfWeek: mealPlanDaySchema,
  servingsPlanned: z.number().int().positive(),
});

export const updateMealPlanEntryRequestSchema = z.object({
  recipeId: z.string().optional(),
  weekOf: z.string().datetime().optional(),
  dayOfWeek: mealPlanDaySchema.optional(),
  servingsPlanned: z.number().int().positive().optional(),
});

export const listMealPlanEntriesResponseSchema = z.object({
  entries: z.array(mealPlanEntrySchema),
});

export const generateShoppingListRequestSchema = z.object({
  weekOf: z.string().datetime(),
});

export const generateShoppingListResponseSchema = z.object({
  bucketId: z.string(),
  todos: z.array(todoSchema),
});

export type MealPlanDay = z.infer<typeof mealPlanDaySchema>;
export type MealPlanEntry = z.infer<typeof mealPlanEntrySchema>;
export type CreateMealPlanEntryRequest = z.infer<typeof createMealPlanEntryRequestSchema>;
export type UpdateMealPlanEntryRequest = z.infer<typeof updateMealPlanEntryRequestSchema>;
export type ListMealPlanEntriesResponse = z.infer<typeof listMealPlanEntriesResponseSchema>;
export type GenerateShoppingListRequest = z.infer<typeof generateShoppingListRequestSchema>;
export type GenerateShoppingListResponse = z.infer<typeof generateShoppingListResponseSchema>;