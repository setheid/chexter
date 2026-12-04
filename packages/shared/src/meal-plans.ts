import { z } from "zod";

import { objectIdSchema } from "./ids";
import { INGREDIENT_NAME_MAX_LENGTH, mealSlotSchema, STORE_QUANTITY_MAX_LENGTH } from "./recipes";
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

export type MealPlanEntryOrderFields = Pick<
  z.infer<typeof mealPlanEntrySchema>,
  "id" | "weekOf" | "dayOfWeek" | "createdAt"
>;

const DAY_ORDER: readonly string[] = mealPlanDaySchema.options;

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The order entries feed the shopping list: by week, by day, then as they
 * were added. The pending-list preview and Generate both sort by it, so the
 * first spelling of an item they meet, which names its line, is the same.
 */
export function compareMealPlanEntries(a: MealPlanEntryOrderFields, b: MealPlanEntryOrderFields): number {
  return (
    compareText(a.weekOf, b.weekOf) ||
    DAY_ORDER.indexOf(a.dayOfWeek) - DAY_ORDER.indexOf(b.dayOfWeek) ||
    compareText(a.createdAt, b.createdAt) ||
    compareText(a.id, b.id)
  );
}

export const createMealPlanEntryRequestSchema = z.object({
  recipeId: objectIdSchema,
  weekOf: z.string().datetime(),
  dayOfWeek: mealPlanDaySchema,
  slot: mealSlotSchema,
  /** At most servingsCeiling(the recipe's servings), which the server checks. */
  servingsPlanned: z.number().int().positive(),
  include: z.boolean().optional(),
});

export const updateMealPlanEntryRequestSchema = z.object({
  recipeId: objectIdSchema.optional(),
  weekOf: z.string().datetime().optional(),
  dayOfWeek: mealPlanDaySchema.optional(),
  slot: mealSlotSchema.optional(),
  /** At most servingsCeiling(the entry's and its recipe's servings), which the server checks. */
  servingsPlanned: z.number().int().positive().optional(),
  include: z.boolean().optional(),
});

export const listMealPlanEntriesResponseSchema = z.object({
  entries: z.array(mealPlanEntrySchema),
});

// Far above the distinct ingredients any real week has. Bounds the work a
// single generate request can ask for.
export const SHOPPING_LIST_MAX_LINES = 1000;

// Ignored names and override names are item keys (groceryItemKey).
// normalizeItem's keys are cut to this length. A name that names no item is
// keyed by its trimmed, lowercased self instead, and lowercasing can lengthen
// a string: "İ" (U+0130), the one character that grows, becomes two UTF-16
// units. So a valid ingredient name's key is at most twice its cap.
export const NORMALIZED_INGREDIENT_NAME_MAX_LENGTH = 2 * INGREDIENT_NAME_MAX_LENGTH;
const normalizedIngredientNameSchema = z.string().max(NORMALIZED_INGREDIENT_NAME_MAX_LENGTH);

export const generateShoppingListRequestSchema = z.object({
  weekOf: z.string().datetime(),
  // Ingredients the user ignored on the pending-list preview, plus any manual
  // quantity overrides they typed in, both by item key (groceryItemKey), as
  // the preview keys its lines. The field names are older than item keys and
  // stay, so a page left open across a deploy still sends a request the
  // server accepts. An override replaces a store quantity in the task note,
  // so it has the same length cap; anything longer would overflow the todo
  // notes contract. Overrides are a list, not an object keyed by name: the
  // server's JSON parser refuses some keys ("__proto__") as object keys.
  excludedIngredientNames: z.array(normalizedIngredientNameSchema).max(SHOPPING_LIST_MAX_LINES).optional(),
  ingredientQuantityOverrides: z
    .array(
      z.object({
        name: normalizedIngredientNameSchema,
        quantity: z.string().max(STORE_QUANTITY_MAX_LENGTH),
      }),
    )
    .max(SHOPPING_LIST_MAX_LINES)
    .optional(),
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
export type IngredientQuantityOverride = NonNullable<
  GenerateShoppingListRequest["ingredientQuantityOverrides"]
>[number];
export type GenerateShoppingListResponse = z.infer<typeof generateShoppingListResponseSchema>;
