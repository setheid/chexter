import { describe, expect, it } from "vitest";

import type { RecurrenceRule } from "@todo-app/shared";

import { describeRepeat, draftOf, ruleOf, WEEKDAY_NAMES, withChoice } from "../src/lib/repeat";

const rule = (freq: RecurrenceRule["freq"], interval = 1, byWeekday: RecurrenceRule["byWeekday"] = null) => ({
  freq,
  interval,
  byWeekday,
});

describe("describeRepeat", () => {
  it.each([
    [rule("daily"), "Daily"],
    [rule("daily", 3), "Every 3 days"],
    [rule("weekly"), "Weekly"],
    [rule("weekly", 2), "Every 2 weeks"],
    [rule("weekly", 2, [4, 1]), "Every 2 weeks on Mon, Thu"],
    [rule("weekly", 1, [0, 6]), "Weekly on Sat, Sun"],
    [rule("monthly"), "Monthly"],
    [rule("monthly", 6), "Every 6 months"],
  ])("%j reads %s", (repeat, text) => {
    expect(describeRepeat(repeat)).toBe(text);
  });
});

describe("the Repeat field", () => {
  it("shows each preset as itself, and anything else as Custom", () => {
    expect(draftOf(null).choice).toBe("");
    expect(draftOf(rule("daily")).choice).toBe("daily");
    expect(draftOf(rule("weekly")).choice).toBe("weekly");
    expect(draftOf(rule("weekly", 2)).choice).toBe("biweekly");
    expect(draftOf(rule("monthly")).choice).toBe("monthly");
    expect(draftOf(rule("weekly", 1, [1]))).toEqual({ choice: "custom", interval: "1", unit: "weekly", days: [1] });
    expect(draftOf(rule("daily", 3))).toEqual({ choice: "custom", interval: "3", unit: "daily", days: [] });
  });

  it("gives back the rule it shows", () => {
    for (const repeat of [rule("daily"), rule("weekly", 2), rule("monthly", 4), rule("weekly", 3, [1, 3, 5])]) {
      expect(ruleOf(draftOf(repeat))).toEqual(repeat);
    }
    expect(ruleOf(draftOf(null))).toBeNull();
  });

  it("repeats a custom week with no day ticked on the due date's weekday, and drops days from other units", () => {
    expect(ruleOf({ choice: "custom", interval: "2", unit: "weekly", days: [] })).toEqual(rule("weekly", 2));
    expect(ruleOf({ choice: "custom", interval: "2", unit: "monthly", days: [1] })).toEqual(rule("monthly", 2));
  });

  it("has no rule while the custom interval isn't a whole number from 1 to 99", () => {
    for (const interval of ["", "0", "100", "1.5", "-2", "two"]) {
      expect(ruleOf({ choice: "custom", interval, unit: "daily", days: [] }), interval).toBeUndefined();
    }
  });
});

describe("choosing a repeat", () => {
  it("starts Custom from the preset that was chosen", () => {
    const custom = withChoice(withChoice(draftOf(null), "monthly"), "custom");
    expect(custom).toEqual({ choice: "custom", interval: "1", unit: "monthly", days: [] });
    expect(ruleOf(custom)).toEqual(rule("monthly"));
    expect(withChoice(draftOf(rule("weekly", 2)), "custom")).toMatchObject({ interval: "2", unit: "weekly" });
  });

  it("keeps Custom's fields when it is picked from Doesn't repeat, or left and picked again", () => {
    const custom = draftOf(rule("daily", 3));
    expect(withChoice(withChoice(custom, ""), "custom")).toEqual(custom);
  });

  it("names the weekdays as the meal plan does, Sunday first", () => {
    expect(WEEKDAY_NAMES).toEqual(["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]);
  });
});
