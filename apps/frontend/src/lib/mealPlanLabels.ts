import type { MealPlanDay, MealSlot } from "@todo-app/shared";

export const DAYS: Array<{ day: MealPlanDay; short: string; label: string }> = [
  { day: "monday", short: "Mon", label: "Monday" },
  { day: "tuesday", short: "Tue", label: "Tuesday" },
  { day: "wednesday", short: "Wed", label: "Wednesday" },
  { day: "thursday", short: "Thu", label: "Thursday" },
  { day: "friday", short: "Fri", label: "Friday" },
  { day: "saturday", short: "Sat", label: "Saturday" },
  { day: "sunday", short: "Sun", label: "Sunday" },
];

export const SLOTS: Array<{ slot: MealSlot; label: string }> = [
  { slot: "breakfast", label: "Breakfast" },
  { slot: "lunch", label: "Lunch" },
  { slot: "dinner", label: "Dinner" },
];

export function dayShort(day: MealPlanDay) {
  return DAYS.find((entry) => entry.day === day)?.short ?? day;
}

export function dayLabel(day: MealPlanDay) {
  return DAYS.find((entry) => entry.day === day)?.label ?? day;
}

export function slotLabel(slot: MealSlot | null) {
  if (!slot) {
    return "Meal";
  }
  return SLOTS.find((entry) => entry.slot === slot)?.label ?? slot;
}
