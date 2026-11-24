import { describe, expect, it } from "vitest";

import {
  addDays,
  addMonthsClamped,
  daysBetween,
  mondayOf,
  nextOccurrenceDay,
  recurrenceRuleSchema,
  sameRecurrenceRule,
  startRecurrence,
  todoSchema,
  weekdayOf,
  type Recurrence,
  type RecurrenceFreq,
  type RecurrenceRule,
  type Weekday,
} from "../src";

// 2026-11-23 is a Monday.
const MON = 1;
const THU = 4;
const FRI = 5;
const SUN = 0;

function series(
  freq: RecurrenceFreq,
  interval: number,
  anchor: string,
  { slot = anchor, byWeekday = null }: { slot?: string; byWeekday?: Weekday[] | null } = {},
): Recurrence {
  return { freq, interval, byWeekday, anchor, slot };
}

describe("nextOccurrenceDay", () => {
  it.each([
    // [what, recurrence, today, next]
    ["daily, on the day", series("daily", 1, "2026-11-23"), "2026-11-23", "2026-11-24"],
    ["every 3 days", series("daily", 3, "2026-11-23"), "2026-11-23", "2026-11-26"],
    ["every 3 days, completed early", series("daily", 3, "2026-11-23"), "2026-11-21", "2026-11-26"],
    ["every 3 days, three periods late", series("daily", 3, "2026-11-23"), "2026-12-02", "2026-12-05"],
    ["every 3 days, late between periods", series("daily", 3, "2026-11-23"), "2026-11-30", "2026-12-02"],
    ["weekly, on the day", series("weekly", 1, "2026-11-23"), "2026-11-23", "2026-11-30"],
    ["every 2 weeks", series("weekly", 2, "2026-11-23"), "2026-11-23", "2026-12-07"],
    ["weekly, completed early", series("weekly", 1, "2026-11-23"), "2026-11-20", "2026-11-30"],
    ["weekly, three periods late", series("weekly", 1, "2026-11-23"), "2026-12-16", "2026-12-21"],
    ["weekly, late onto a series day", series("weekly", 1, "2026-11-23"), "2026-11-30", "2026-12-07"],
    ["Mon and Thu, from Mon", series("weekly", 1, "2026-11-23", { byWeekday: [MON, THU] }), "2026-11-23", "2026-11-26"],
    [
      "Mon and Thu, from Thu",
      series("weekly", 1, "2026-11-23", { byWeekday: [THU, MON], slot: "2026-11-26" }),
      "2026-11-26",
      "2026-11-30",
    ],
    [
      "every 2 weeks on Mon and Thu skips a week",
      series("weekly", 2, "2026-11-23", { byWeekday: [MON, THU], slot: "2026-11-26" }),
      "2026-11-26",
      "2026-12-07",
    ],
    [
      "a Sunday ends the anchor's week (weeks run Monday to Sunday)",
      series("weekly", 2, "2026-11-23", { byWeekday: [SUN, MON] }),
      "2026-11-23",
      "2026-11-29",
    ],
    [
      "after that Sunday, the next series week",
      series("weekly", 2, "2026-11-23", { byWeekday: [SUN, MON], slot: "2026-11-29" }),
      "2026-11-29",
      "2026-12-07",
    ],
    [
      "weekdays that leave out the anchor's own",
      series("weekly", 1, "2026-11-25", { byWeekday: [MON, FRI] }),
      "2026-11-25",
      "2026-11-27",
    ],
    [
      "an occurrence moved to a later day counts from its slot",
      series("weekly", 1, "2026-11-23", { slot: "2026-11-23" }),
      "2026-11-25",
      "2026-11-30",
    ],
    ["monthly from the 31st, to February", series("monthly", 1, "2026-01-31"), "2026-01-31", "2026-02-28"],
    [
      "monthly from the 31st, back to the 31st",
      series("monthly", 1, "2026-01-31", { slot: "2026-02-28" }),
      "2026-02-28",
      "2026-03-31",
    ],
    ["monthly from the 31st, in a leap year", series("monthly", 1, "2028-01-31"), "2028-01-31", "2028-02-29"],
    ["every 12 months from Feb 29", series("monthly", 12, "2028-02-29"), "2028-02-29", "2029-02-28"],
    ["every 2 months", series("monthly", 2, "2026-01-15"), "2026-01-15", "2026-03-15"],
    [
      "monthly, completed early",
      series("monthly", 1, "2026-01-31", { slot: "2026-02-28" }),
      "2026-02-20",
      "2026-03-31",
    ],
    ["monthly, late", series("monthly", 1, "2026-01-31"), "2026-04-15", "2026-04-30"],
    ["every 3 months, over a year end", series("monthly", 3, "2026-11-30"), "2026-11-30", "2027-02-28"],
  ])("%s", (_, recurrence, today, next) => {
    expect(nextOccurrenceDay(recurrence, today)).toBe(next);
  });

  it.each([
    // [what, recurrence, today, due, next]
    [
      "an occurrence moved later and completed early comes after its due day",
      series("weekly", 1, "2026-11-02"),
      "2026-11-05",
      "2026-11-11",
      "2026-11-16",
    ],
    [
      "an occurrence moved later and completed on its due day",
      series("weekly", 1, "2026-11-02"),
      "2026-11-11",
      "2026-11-11",
      "2026-11-16",
    ],
    [
      "an occurrence moved earlier still comes after its slot",
      series("weekly", 1, "2026-11-23", { slot: "2026-11-30" }),
      "2026-11-25",
      "2026-11-25",
      "2026-12-07",
    ],
    ["a due day on a series day is passed", series("daily", 1, "2026-11-23"), "2026-11-23", "2026-11-26", "2026-11-27"],
  ])("%s", (_, recurrence, today, due, next) => {
    expect(nextOccurrenceDay(recurrence, today, due)).toBe(next);
  });

  // The series by its definition, day by day, for the rules the table can't
  // list exhaustively.
  function inSeries(recurrence: Recurrence, day: string): boolean {
    const { anchor, interval } = recurrence;
    if (day < anchor) return false;
    if (recurrence.freq === "daily") return daysBetween(anchor, day) % interval === 0;
    if (recurrence.freq === "weekly") {
      const weekdays = recurrence.byWeekday ?? [weekdayOf(anchor)];
      const weeks = daysBetween(mondayOf(anchor), mondayOf(day)) / 7;
      return weekdays.includes(weekdayOf(day)) && weeks % interval === 0;
    }
    for (let periods = 0; ; periods += 1) {
      const candidate = addMonthsClamped(anchor, periods * interval, Number(anchor.slice(8, 10)));
      if (candidate >= day) return candidate === day;
    }
  }

  function firstInSeriesAfter(recurrence: Recurrence, after: string): string {
    for (let day = addDays(after, 1); ; day = addDays(day, 1)) {
      if (inSeries(recurrence, day)) return day;
    }
  }

  it("agrees with the series' definition for many rules, slots and days", () => {
    const anchors = ["2026-11-23", "2026-11-25", "2026-11-29", "2027-01-31", "2028-02-29"];
    const weekdaySets: Array<Weekday[] | null> = [null, [MON], [SUN, THU], [MON, 2, 3, FRI, 6]];
    const rules: Array<Pick<Recurrence, "freq" | "interval" | "byWeekday">> = [];
    for (const interval of [1, 2, 3, 5]) {
      rules.push({ freq: "daily", interval, byWeekday: null });
      rules.push({ freq: "monthly", interval, byWeekday: null });
      for (const byWeekday of weekdaySets) rules.push({ freq: "weekly", interval, byWeekday });
    }

    for (const anchor of anchors) {
      for (const rule of rules) {
        let recurrence: Recurrence = { ...rule, anchor, slot: anchor };
        // Walk the series, completing each occurrence on a different day:
        // early, on the day, or up to 40 days late.
        for (const lateness of [0, -2, 1, 7, 40, 0, 15]) {
          const today = addDays(recurrence.slot, lateness);
          const after = recurrence.slot > today ? recurrence.slot : today;
          const next = nextOccurrenceDay(recurrence, today);
          expect(next, `${JSON.stringify(recurrence)} on ${today}`).toBe(firstInSeriesAfter(recurrence, after));
          recurrence = { ...recurrence, slot: next };
        }
      }
    }
  });
});

describe("recurrence rules", () => {
  it("takes weekdays only on a weekly rule, each once", () => {
    expect(recurrenceRuleSchema.safeParse({ freq: "weekly", interval: 1, byWeekday: [MON, THU] }).success).toBe(true);
    expect(recurrenceRuleSchema.safeParse({ freq: "daily", interval: 1, byWeekday: [MON] }).success).toBe(false);
    expect(recurrenceRuleSchema.safeParse({ freq: "weekly", interval: 1, byWeekday: [MON, MON] }).success).toBe(false);
    expect(recurrenceRuleSchema.safeParse({ freq: "weekly", interval: 1, byWeekday: [] }).success).toBe(false);
    expect(recurrenceRuleSchema.safeParse({ freq: "weekly", interval: 1, byWeekday: [7] }).success).toBe(false);
  });

  it("takes an interval from 1 to 99", () => {
    for (const [interval, ok] of [
      [0, false],
      [1, true],
      [99, true],
      [100, false],
      [1.5, false],
    ] as const) {
      expect(recurrenceRuleSchema.safeParse({ freq: "daily", interval, byWeekday: null }).success).toBe(ok);
    }
  });

  it("compares rules with their weekdays in any order", () => {
    const rule: RecurrenceRule = { freq: "weekly", interval: 2, byWeekday: [THU, MON] };
    expect(sameRecurrenceRule(rule, { ...rule, byWeekday: [MON, THU] })).toBe(true);
    expect(sameRecurrenceRule(rule, { ...rule, interval: 1 })).toBe(false);
    expect(sameRecurrenceRule(rule, null)).toBe(false);
    expect(sameRecurrenceRule(null, null)).toBe(true);
  });

  it("starts a series on a day, with its weekdays in order", () => {
    expect(startRecurrence({ freq: "weekly", interval: 1, byWeekday: [THU, MON] }, "2026-11-23")).toEqual({
      freq: "weekly",
      interval: 1,
      byWeekday: [MON, THU],
      anchor: "2026-11-23",
      slot: "2026-11-23",
    });
  });
});

describe("a todo's recurrence", () => {
  it("reads as null when missing, as in a list cached before repeats existed", () => {
    const cached = {
      id: "507f1f77bcf86cd799439011",
      title: "Water plants",
      notes: null,
      bucketId: null,
      status: "active",
      isFlagged: false,
      source: "manual",
      dueDate: null,
      priorityOrder: 0,
      completedAt: null,
      createdAt: "2026-11-23T00:00:00.000Z",
      updatedAt: "2026-11-23T00:00:00.000Z",
    };

    expect(todoSchema.parse(cached).recurrence).toBeNull();
  });
});
