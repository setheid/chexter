import type { MealPlanDay, MealSlot } from "@todo-app/shared";

export const DAYS: Array<{ day: MealPlanDay; short: string }> = [
  { day: "monday", short: "Mon" },
  { day: "tuesday", short: "Tue" },
  { day: "wednesday", short: "Wed" },
  { day: "thursday", short: "Thu" },
  { day: "friday", short: "Fri" },
  { day: "saturday", short: "Sat" },
  { day: "sunday", short: "Sun" },
];

export const SLOTS: Array<{ slot: MealSlot; label: string }> = [
  { slot: "breakfast", label: "Breakfast" },
  { slot: "lunch", label: "Lunch" },
  { slot: "dinner", label: "Dinner" },
];

export function dayShort(day: MealPlanDay) {
  return DAYS.find((entry) => entry.day === day)?.short ?? day;
}

export function slotLabel(slot: MealSlot | null) {
  if (!slot) {
    return "Meal";
  }
  return SLOTS.find((entry) => entry.slot === slot)?.label ?? slot;
}
