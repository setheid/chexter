import { mealPlanEntrySchema, type MealPlanEntry } from "@todo-app/shared";

import type { MealPlanEntryDocument } from "../../db/collections";

export function mapMealPlanEntry(entry: MealPlanEntryDocument): MealPlanEntry {
  return mealPlanEntrySchema.parse({
    id: entry._id!.toHexString(),
    recipeId: entry.recipeId.toHexString(),
    weekOf: entry.weekOf.toISOString(),
    dayOfWeek: entry.dayOfWeek,
    slot: entry.slot,
    servingsPlanned: entry.servingsPlanned,
    include: entry.include,
    createdAt: entry.createdAt.toISOString(),
    updatedAt: entry.updatedAt.toISOString(),
  });
}
