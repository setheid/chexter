import { z } from "zod";

/**
 * Calendar dates. A day is a "YYYY-MM-DD" string with no time zone. A due
 * date is stored as its day's UTC midnight ("2026-11-23T00:00:00.000Z") and
 * means the day in its first ten characters, wherever the reader is. The
 * arithmetic below runs on UTC dates, so it never meets a DST change or the
 * machine's zone; only `localDay` reads the local clock.
 */
export type Day = string;

const DAY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A real calendar date in "YYYY-MM-DD" form ("2026-02-30" is refused). */
export const daySchema = z
  .string()
  .refine((value) => toUtcDate(value) !== null, "Expected a calendar date as YYYY-MM-DD");

/**
 * A due date as a request sends it: a calendar date's UTC midnight, exactly as
 * `dayToIso` writes it. Any other time of day is refused rather than cut down
 * to its UTC date, which would be a different day for a sender east of UTC.
 */
export const dueDateSchema = z
  .string()
  .refine(
    (value) => value === dayToIso(dueDay(value)) && toUtcDate(dueDay(value)) !== null,
    "Expected a due date as a calendar date's UTC midnight, YYYY-MM-DDT00:00:00.000Z",
  );

/** Sunday is 0, as `Date.getDay` counts. */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export const weekdaySchema = z.literal([0, 1, 2, 3, 4, 5, 6]);

/**
 * UTC midnight of a date; out-of-range months and days roll over. Unlike
 * `Date.UTC`, it doesn't read years 0 to 99 as 1900 to 1999.
 */
function utcDate(year: number, monthIndex: number, date: number): Date {
  const utc = new Date(0);
  utc.setUTCFullYear(year, monthIndex, date);
  return utc;
}

function toUtcDate(day: Day): Date | null {
  const match = DAY_PATTERN.exec(day);
  if (!match) {
    return null;
  }
  const [year, month, date] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const utc = utcDate(year, month - 1, date);
  // "02-30" rolls over into March; a real date comes back unchanged.
  return utc.getUTCFullYear() === year && utc.getUTCMonth() === month - 1 && utc.getUTCDate() === date ? utc : null;
}

function parseDay(day: Day): Date {
  const utc = toUtcDate(day);
  if (!utc) {
    throw new RangeError(`Not a calendar date: ${JSON.stringify(day)}`);
  }
  return utc;
}

function formatDay(year: number, monthIndex: number, date: number): Day {
  return `${String(year).padStart(4, "0")}-${String(monthIndex + 1).padStart(2, "0")}-${String(date).padStart(2, "0")}`;
}

function fromUtcDate(utc: Date): Day {
  return formatDay(utc.getUTCFullYear(), utc.getUTCMonth(), utc.getUTCDate());
}

/** A stored due date's day: its first ten characters. */
export function dueDay(iso: string): Day {
  return iso.slice(0, 10);
}

/** The UTC calendar date of an instant: a stored due date's day, or the server's today. */
export function utcDay(date: Date = new Date()): Day {
  return dueDay(date.toISOString());
}

/**
 * The calendar date an instant falls on in an IANA time zone: a sale that
 * ends at 04:59:59.999Z ends on the previous day in New York. Throws a
 * RangeError for a zone `Intl` doesn't know.
 */
export function dayInZone(instant: Date | string, timeZone: string): Day {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(instant));
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
  return formatDay(part("year"), part("month") - 1, part("day"));
}

/** The calendar date it is at `date` on this machine's clock. */
export function localDay(date: Date = new Date()): Day {
  return formatDay(date.getFullYear(), date.getMonth(), date.getDate());
}

/** The stored form of a day: its UTC midnight. */
export function dayToIso(day: Day): string {
  return `${day}T00:00:00.000Z`;
}

/** Milliseconds in a (UTC) day. */
export const DAY_MS = 86_400_000;

/** Whole days from `from` to `to`: negative when `to` comes first. */
export function daysBetween(from: Day, to: Day): number {
  return Math.round((parseDay(to).getTime() - parseDay(from).getTime()) / DAY_MS);
}

export function addDays(day: Day, n: number): Day {
  const utc = parseDay(day);
  utc.setUTCDate(utc.getUTCDate() + n);
  return fromUtcDate(utc);
}

/**
 * The day `n` months after `day`'s month, on `dayOfMonth` or the month's last
 * day when it is shorter: from Jan 31 with dayOfMonth 31, one month is Feb 28
 * (29 in a leap year) and two are Mar 31.
 */
export function addMonthsClamped(day: Day, n: number, dayOfMonth: number): Day {
  const utc = parseDay(day);
  const target = utcDate(utc.getUTCFullYear(), utc.getUTCMonth() + n, 1);
  const year = target.getUTCFullYear();
  const monthIndex = target.getUTCMonth();
  const lastDay = utcDate(year, monthIndex + 1, 0).getUTCDate();
  return formatDay(year, monthIndex, Math.min(Math.max(1, dayOfMonth), lastDay));
}

export function weekdayOf(day: Day): Weekday {
  return parseDay(day).getUTCDay() as Weekday;
}

/** The Monday on or before `day`. */
export function mondayOf(day: Day): Day {
  return addDays(day, -((weekdayOf(day) + 6) % 7));
}
