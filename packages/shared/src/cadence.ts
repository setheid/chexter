/**
 * Repeat suggestions (Phase 4 T10, roadmap 4a): a task done on a regular
 * cadence lately is offered as a repeating one. The server keeps a log of
 * completions by title and runs `detectCadence` on a completion; the app only
 * ever asks, and nothing repeats until the user says yes.
 */
import { daysBetween, type Day } from "./calendar";
import type { RecurrenceFreq, RecurrenceRule } from "./recurrence";

/** How often a task has been done: one of the repeats the app offers. */
export type Cadence = { freq: RecurrenceFreq; interval: number };

/** The rule a cadence offers: no weekdays, so it repeats on the due date's weekday. */
export function ruleForCadence({ freq, interval }: Cadence): RecurrenceRule {
  return { freq, interval, byWeekday: null };
}

/**
 * The longest a title key gets, in UTF-16 code units (what zod's max counts).
 * A key is cut to it rather than checked against it, since NFKC and
 * lowercasing can make a key longer than its title, so it needn't match the
 * title limit (TODO_TITLE_MAX_LENGTH).
 */
export const TITLE_KEY_MAX_LENGTH = 240;

/**
 * What makes two tasks the same task for the log: the title lowercased,
 * trimmed, with runs of whitespace as one space and trailing punctuation gone,
 * so "Water plants!" and "water  plants" are one, and cut to
 * TITLE_KEY_MAX_LENGTH (never inside a surrogate pair). Not `normalizeItem`:
 * these are any tasks, not grocery items, and "Call Mom" must not lose a word.
 */
export function taskTitleKey(title: string): string {
  const collapsed = title.normalize("NFKC").toLowerCase().trim().replace(/\s+/gu, " ");
  let key = collapsed.slice(0, TITLE_KEY_MAX_LENGTH);
  if (/[\uD800-\uDBFF]$/.test(key)) {
    key = key.slice(0, -1);
  }
  return key.replace(/[.,;:!?…\s]+$/u, "");
}

/** How many completions it takes, and how far back they may go. */
export const CADENCE_COMPLETIONS = 3;
export const CADENCE_WINDOW_DAYS = 120;

/** Each cadence, and the gaps in days between completions that fit it. */
const CADENCES: Array<Cadence & { min: number; max: number }> = [
  { freq: "daily", interval: 1, min: 1, max: 1 },
  { freq: "weekly", interval: 1, min: 6, max: 8 },
  { freq: "weekly", interval: 2, min: 13, max: 15 },
  { freq: "monthly", interval: 1, min: 27, max: 33 },
];

/**
 * The cadence the last three completion days fit, or null. `completedDays`
 * may come in any order, and a day listed twice counts once (two tasks of the
 * same title done the same day are one day's doing). Both gaps between the
 * last three days must fit the same cadence. The caller passes only days in
 * the window (CADENCE_WINDOW_DAYS).
 */
export function detectCadence(completedDays: Day[]): Cadence | null {
  const [first, second, third] = [...new Set(completedDays)].sort().slice(-CADENCE_COMPLETIONS);
  if (!first || !second || !third) {
    return null;
  }
  const gaps = [daysBetween(first, second), daysBetween(second, third)];
  const fit = CADENCES.find(({ min, max }) => gaps.every((gap) => gap >= min && gap <= max));
  return fit ? { freq: fit.freq, interval: fit.interval } : null;
}
