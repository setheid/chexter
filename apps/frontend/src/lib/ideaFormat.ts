/**
 * Words for the meal ideas row (Phase 6 T8). Pure.
 */
import { cuisineLabel, type Familiarity, type MealIdea } from "@todo-app/shared/meal-ideas";

/** "35 min", "1 hr 15 min", "4 hr". */
export function formatMinutes(total: number): string {
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  if (hours === 0) return `${minutes} min`;
  return minutes === 0 ? `${hours} hr` : `${hours} hr ${minutes} min`;
}

/** "Mexican · 35 min". */
export function ideaMeta(idea: Pick<MealIdea, "cuisine" | "totalMinutes">): string {
  return `${cuisineLabel(idea.cuisine)} · ${formatMinutes(idea.totalMinutes)}`;
}

/** New ideas" description while some are left: "2 more this week", "1 more this week". */
export function refreshesLabel(left: number): string {
  return `${left} more this week`;
}

/**
 * When New ideas comes back, in the user"s own time: "New ideas from Sunday,
 * 7 PM" (Monday 00:00 UTC is Sunday evening in the US). Minutes only when the
 * zone"s offset gives some ("Monday, 5:30 AM").
 */
export function nextAllowedLabel(iso: string, timeZone?: string): string {
  const at = new Date(iso);
  const weekday = new Intl.DateTimeFormat(undefined, { weekday: "long", timeZone }).format(at);
  const minutes = Number(new Intl.DateTimeFormat("en-US", { minute: "numeric", timeZone }).format(at));
  const time = new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    ...(minutes ? { minute: "2-digit" } : {}),
    timeZone,
  }).format(at);
  return `New ideas from ${weekday}, ${time}`;
}

/** "You buy 4 of these ingredients" (owner, 2026-12-15); nothing when none are bought. */
export function familiarityLabel(f: Familiarity): string | null {
  return f.bought > 0 ? `You buy ${f.bought} of these ingredients` : null;
}

/** "January 1": when a spent month"s budget comes back (`budget.resetsOn`, a UTC day). */
export function resetDayLabel(day: string): string {
  return new Intl.DateTimeFormat(undefined, { month: "long", day: "numeric", timeZone: "UTC" }).format(
    new Date(`${day}T12:00:00.000Z`),
  );
}

/** "Wednesday, Dec 16": a day of the week shown in Weekly Plan. */
export function planDayLabel(weekOf: string, index: number): string {
  const day = new Date(`${weekOf}T12:00:00.000Z`);
  day.setUTCDate(day.getUTCDate() + index);
  return new Intl.DateTimeFormat(undefined, {
    weekday: "long",
    month: "short",
    day: "numeric",
    timeZone: "UTC",
  }).format(day);
}
