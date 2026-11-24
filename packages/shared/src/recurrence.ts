/**
 * Repeating tasks (Phase 4 T4). A repeating task is one occurrence of a
 * series: its `recurrence` holds the rule, the `anchor` the series counts
 * from, and its own `slot` in the series. Completing it creates the next
 * occurrence, dated by `nextOccurrenceDay`. Dates are calendar days (see
 * calendar.ts), so none of this depends on a time zone.
 */
import { z } from "zod";

import {
  addDays,
  addMonthsClamped,
  daySchema,
  daysBetween,
  mondayOf,
  weekdayOf,
  weekdaySchema,
  type Day,
  type Weekday,
} from "./calendar";

export const recurrenceFreqSchema = z.enum(["daily", "weekly", "monthly"]);

const ruleShape = {
  freq: recurrenceFreqSchema,
  /** Every `interval` days, weeks or months. */
  interval: z.number().int().min(1).max(99),
  /** Weekly only: the weekdays it falls on. Null means the anchor's weekday. */
  byWeekday: z.array(weekdaySchema).min(1).max(7).nullable(),
};

type RuleFields = { freq: RecurrenceFreq; byWeekday: Weekday[] | null };

function weekdaysOnlyWhenWeekly(rule: RuleFields): boolean {
  return rule.byWeekday === null || rule.freq === "weekly";
}

function weekdaysOnce(rule: RuleFields): boolean {
  return rule.byWeekday === null || new Set(rule.byWeekday).size === rule.byWeekday.length;
}

const onlyWeekly = { message: "Only a weekly repeat takes weekdays", path: ["byWeekday"] };
const once = { message: "Each weekday can be listed once", path: ["byWeekday"] };

/** A repeat as a request sets it. */
export const recurrenceRuleSchema = z
  .object(ruleShape)
  .refine(weekdaysOnlyWhenWeekly, onlyWeekly)
  .refine(weekdaysOnce, once);

/**
 * A repeat as a task carries it. `anchor` is the day the series counts from;
 * `slot` is this occurrence's day in the series. The task's due date is its
 * slot unless it was moved for this occurrence only.
 */
export const recurrenceSchema = z
  .object({ ...ruleShape, anchor: daySchema, slot: daySchema })
  .refine(weekdaysOnlyWhenWeekly, onlyWeekly)
  .refine(weekdaysOnce, once);

/** Which of a repeating task's occurrences a due-date change moves: this one, or the series from here on. */
export const dueDateScopeSchema = z.enum(["this", "series"]);

export type RecurrenceFreq = z.infer<typeof recurrenceFreqSchema>;
export type RecurrenceRule = z.infer<typeof recurrenceRuleSchema>;
export type Recurrence = z.infer<typeof recurrenceSchema>;
export type DueDateScope = z.infer<typeof dueDateScopeSchema>;

/** The weekdays sorted Sunday first, so two rules that list the same days compare equal. */
function sortedWeekdays(byWeekday: Weekday[] | null): Weekday[] | null {
  return byWeekday ? [...byWeekday].sort((left, right) => left - right) : null;
}

/** Whether two rules repeat the same way (weekdays in any order). Null is "doesn't repeat". */
export function sameRecurrenceRule(left: RecurrenceRule | null, right: RecurrenceRule | null): boolean {
  if (!left || !right) {
    return left === right;
  }
  return (
    left.freq === right.freq &&
    left.interval === right.interval &&
    JSON.stringify(sortedWeekdays(left.byWeekday)) === JSON.stringify(sortedWeekdays(right.byWeekday))
  );
}

/** A series of `rule` that starts on `day`: its anchor and its first slot. */
export function startRecurrence(rule: RecurrenceRule, day: Day): Recurrence {
  return {
    freq: rule.freq,
    interval: rule.interval,
    byWeekday: sortedWeekdays(rule.byWeekday),
    anchor: day,
    slot: day,
  };
}

/** Days after Monday, so a week runs Monday to Sunday. */
function daysAfterMonday(weekday: Weekday): number {
  return (weekday + 6) % 7;
}

// Each search below settles within two or three steps; the bound only turns
// a mistake into an error instead of a hung request.
const MAX_STEPS = 10;

/**
 * The day of the next occurrence: the first day of the series strictly after
 * this occurrence's slot, its due day (`due`, which differs from the slot
 * after an "only this one" move) and `today`. Occurrences missed while the
 * task sat undone are skipped, the next one never falls before the one just
 * completed, and the schedule never drifts toward the day it was completed,
 * because it is counted from the anchor.
 *
 * - daily: the anchor plus a multiple of `interval` days.
 * - weekly: each of `byWeekday` (or the anchor's weekday) in weeks a multiple
 *   of `interval` after the anchor's week, on or after the anchor. Weeks run
 *   Monday to Sunday.
 * - monthly: the anchor's day of the month every `interval` months, or the
 *   month's last day when it is shorter (Jan 31, Feb 28, Mar 31).
 */
export function nextOccurrenceDay(recurrence: Recurrence, today: Day, due: Day | null = null): Day {
  const { anchor, interval } = recurrence;
  const after = [recurrence.slot, today, due ?? today].reduce((latest, day) => (day > latest ? day : latest));

  if (recurrence.freq === "daily") {
    const elapsed = daysBetween(anchor, after);
    const periods = elapsed < 0 ? 0 : Math.floor(elapsed / interval) + 1;
    return addDays(anchor, periods * interval);
  }

  if (recurrence.freq === "weekly") {
    const offsets = [...new Set((recurrence.byWeekday ?? [weekdayOf(anchor)]).map(daysAfterMonday))].sort(
      (left, right) => left - right,
    );
    const anchorWeek = mondayOf(anchor);
    const weeksElapsed = Math.max(0, Math.floor(daysBetween(anchorWeek, mondayOf(after)) / 7));
    // The first week of the series that isn't before `after`'s week.
    let week = Math.ceil(weeksElapsed / interval) * interval;
    for (let step = 0; step < MAX_STEPS; step += 1, week += interval) {
      const monday = addDays(anchorWeek, week * 7);
      for (const offset of offsets) {
        const day = addDays(monday, offset);
        if (day > after && day >= anchor) {
          return day;
        }
      }
    }
  } else {
    const dayOfMonth = Number(anchor.slice(8, 10));
    const monthsElapsed =
      (Number(after.slice(0, 4)) - Number(anchor.slice(0, 4))) * 12 +
      (Number(after.slice(5, 7)) - Number(anchor.slice(5, 7)));
    // The series month at or before `after`'s month, then forward.
    let periods = Math.max(0, Math.floor(monthsElapsed / interval));
    for (let step = 0; step < MAX_STEPS; step += 1, periods += 1) {
      const day = addMonthsClamped(anchor, periods * interval, dayOfMonth);
      if (day > after) {
        return day;
      }
    }
  }
  throw new Error(`No next occurrence found for ${JSON.stringify(recurrence)} after ${after}`);
}
