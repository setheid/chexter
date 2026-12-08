import type { MealPlanDay, MealSlot, RecipeType } from "@todo-app/shared";

export const DAYS: Array<{ day: MealPlanDay; short: string; label: string }> = [
  { day: "monday", short: "Mon", label: "Monday" },
  { day: "tuesday", short: "Tue", label: "Tuesday" },
  { day: "wednesday", short: "Wed", label: "Wednesday" },
  { day: "thursday", short: "Thu", label: "Thursday" },
  { day: "friday", short: "Fri", label: "Friday" },
  { day: "saturday", short: "Sat", label: "Saturday" },
  { day: "sunday", short: "Sun", label: "Sunday" },
];

/** The meal plan's rows. */
export const SLOTS: Array<{ slot: MealSlot; label: string }> = [
  { slot: "breakfast", label: "Breakfast" },
  { slot: "lunch", label: "Lunch" },
  { slot: "dinner", label: "Dinner" },
];

/** What a recipe can be: one of the meals, or a side or dessert to go with one. */
export const RECIPE_TYPES: Array<{ type: RecipeType; label: string }> = [
  ...SLOTS.map(({ slot, label }) => ({ type: slot, label })),
  { type: "side", label: "Side" },
  { type: "dessert", label: "Dessert" },
];

export function dayShort(day: MealPlanDay) {
  return DAYS.find((entry) => entry.day === day)?.short ?? day;
}

export function dayLabel(day: MealPlanDay) {
  return DAYS.find((entry) => entry.day === day)?.label ?? day;
}

/** A meal plan slot's name, or a recipe type's ("Meal" for a recipe with none). */
export function slotLabel(slot: RecipeType | null) {
  if (!slot) {
    return "Meal";
  }
  return RECIPE_TYPES.find((entry) => entry.type === slot)?.label ?? slot;
}
