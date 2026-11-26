import { sameRecurrenceRule, type RecurrenceFreq, type RecurrenceRule, type Weekday } from "@todo-app/shared";

import { dayShort } from "./mealPlanLabels";

/** The Repeat select's choices: "" doesn't repeat. */
export type RepeatChoice = "" | "daily" | "weekly" | "biweekly" | "monthly" | "custom";

/** What the Repeat field holds, Custom's fields included. `interval` is as typed. */
export type RepeatDraft = { choice: RepeatChoice; interval: string; unit: RecurrenceFreq; days: Weekday[] };

const PRESETS = {
  daily: { freq: "daily", interval: 1, byWeekday: null },
  weekly: { freq: "weekly", interval: 1, byWeekday: null },
  biweekly: { freq: "weekly", interval: 2, byWeekday: null },
  monthly: { freq: "monthly", interval: 1, byWeekday: null },
} as const satisfies Record<string, RecurrenceRule>;

/** Short weekday names ("Mon"), the meal plan's, Sunday first as `Weekday` counts. */
export const WEEKDAY_NAMES = (
  ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const
).map(dayShort);

/** The weekdays as the field lists them: weeks run Monday to Sunday. */
export const WEEK: Weekday[] = [1, 2, 3, 4, 5, 6, 0];

const byWeekOrder = (left: Weekday, right: Weekday) => WEEK.indexOf(left) - WEEK.indexOf(right);

/** The field showing `rule`: a preset when it is one, else Custom with its fields. */
export function draftOf(rule: RecurrenceRule | null): RepeatDraft {
  const preset = (Object.keys(PRESETS) as Array<keyof typeof PRESETS>).find((key) =>
    sameRecurrenceRule(PRESETS[key], rule),
  );
  return {
    choice: rule ? (preset ?? "custom") : "",
    interval: String(rule?.interval ?? 1),
    unit: rule?.freq ?? "weekly",
    days: rule?.byWeekday ?? [],
  };
}

/**
 * `draft` with `choice` picked. Custom picked from a preset starts from that
 * preset's rule, so its fields show what was chosen ("Every 1 Months" after
 * Monthly); from Doesn't repeat or Custom, its fields stay as they were.
 */
export function withChoice(draft: RepeatDraft, choice: RepeatChoice): RepeatDraft {
  if (choice === "custom" && draft.choice !== "" && draft.choice !== "custom") {
    return { ...draftOf(PRESETS[draft.choice]), choice };
  }
  return { ...draft, choice };
}

/**
 * The rule the field sets: null for none, undefined while Custom's interval
 * isn't a whole number from 1 to 99. Custom weeks with no day ticked repeat on
 * the due date's weekday.
 */
export function ruleOf(draft: RepeatDraft): RecurrenceRule | null | undefined {
  if (draft.choice !== "custom") {
    return draft.choice ? PRESETS[draft.choice] : null;
  }
  const interval = Number(draft.interval);
  if (!Number.isInteger(interval) || interval < 1 || interval > 99) {
    return undefined;
  }
  const days = draft.unit === "weekly" && draft.days.length ? [...draft.days].sort(byWeekOrder) : null;
  return { freq: draft.unit, interval, byWeekday: days };
}

const UNITS = { daily: "days", weekly: "weeks", monthly: "months" };
const UNIT = { daily: "day", weekly: "week", monthly: "month" };

/** How often a task has been done lately (T10): "every week", "every 2 weeks". */
export function describeCadence({ freq, interval }: Pick<RecurrenceRule, "freq" | "interval">): string {
  return interval === 1 ? `every ${UNIT[freq]}` : `every ${interval} ${UNITS[freq]}`;
}

/** "Weekly", "Every 3 days", "Every 2 weeks on Mon, Thu". */
export function describeRepeat(rule: RecurrenceRule): string {
  // "Daily", "Weekly", "Monthly": the rule's own word, capitalized.
  const every =
    rule.interval === 1
      ? rule.freq[0].toUpperCase() + rule.freq.slice(1)
      : `Every ${rule.interval} ${UNITS[rule.freq]}`;
  const days = rule.byWeekday && [...rule.byWeekday].sort(byWeekOrder).map((day) => WEEKDAY_NAMES[day]);
  return days ? `${every} on ${days.join(", ")}` : every;
}
