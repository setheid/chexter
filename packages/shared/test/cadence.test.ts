import { describe, expect, it } from "vitest";

import { addDays, detectCadence, ruleForCadence, taskTitleKey, TITLE_KEY_MAX_LENGTH } from "../src";

/** Completion days `gaps` apart, ending on 2026-11-25. */
function daysWithGaps(...gaps: number[]): string[] {
  const days = ["2026-11-25"];
  for (const gap of [...gaps].reverse()) {
    days.unshift(addDays(days[0], -gap));
  }
  return days;
}

describe("detectCadence", () => {
  it.each([
    [[1, 1], { freq: "daily", interval: 1 }],
    [[7, 7], { freq: "weekly", interval: 1 }],
    [[6, 8], { freq: "weekly", interval: 1 }],
    [[8, 6], { freq: "weekly", interval: 1 }],
    [[14, 14], { freq: "weekly", interval: 2 }],
    [[13, 15], { freq: "weekly", interval: 2 }],
    [[30, 30], { freq: "monthly", interval: 1 }],
    [[27, 33], { freq: "monthly", interval: 1 }],
  ])("gaps %j are %j", (gaps, cadence) => {
    expect(detectCadence(daysWithGaps(...gaps))).toEqual(cadence);
  });

  it.each([
    [[1, 2]],
    [[2, 2]],
    [[5, 7]],
    [[7, 9]],
    [[7, 14]],
    [[12, 14]],
    [[16, 16]],
    [[26, 30]],
    [[30, 34]],
    [[60, 60]],
  ])("gaps %j fit no cadence", (gaps) => {
    expect(detectCadence(daysWithGaps(...gaps))).toBeNull();
  });

  it("needs three days", () => {
    expect(detectCadence([])).toBeNull();
    expect(detectCadence(daysWithGaps(7))).toBeNull();
  });

  it("reads only the last three, in any order", () => {
    expect(detectCadence(["2026-11-25", "2026-10-01", "2026-11-11", "2026-11-18"])).toEqual({
      freq: "weekly",
      interval: 1,
    });
  });

  it("counts a day listed twice once", () => {
    expect(detectCadence(["2026-11-11", "2026-11-18", "2026-11-25", "2026-11-25"])).toEqual({
      freq: "weekly",
      interval: 1,
    });
    expect(detectCadence(["2026-11-25", "2026-11-25", "2026-11-25"])).toBeNull();
  });

  it("counts across a month and a year", () => {
    expect(detectCadence(["2026-12-17", "2026-12-24", "2026-12-31"])).toEqual({ freq: "weekly", interval: 1 });
    expect(detectCadence(["2026-12-31", "2027-01-01", "2027-01-02"])).toEqual({ freq: "daily", interval: 1 });
  });
});

describe("taskTitleKey", () => {
  it.each([
    ["Water plants", "water plants"],
    ["  Water   PLANTS  ", "water plants"],
    ["Water plants!", "water plants"],
    ["Water plants...", "water plants"],
    ["Call Mom?! ", "call mom"],
    ["Take out\tthe bins", "take out the bins"],
    ["Ｗater plants", "water plants"],
    ["Pay rent (Dec.)", "pay rent (dec.)"],
    ["Buy 2.5 lbs", "buy 2.5 lbs"],
    ["!!!", ""],
  ])("%j is %j", (title, key) => {
    expect(taskTitleKey(title)).toBe(key);
  });

  it("cuts a key that grows past the limit, keeping it a key", () => {
    // NFKC makes "ﷺ" 18 characters, so a short title's key outgrows 240.
    const key = taskTitleKey("ﷺ".repeat(20));
    expect(key.length).toBeLessThanOrEqual(TITLE_KEY_MAX_LENGTH);
    expect(taskTitleKey(key)).toBe(key);
  });

  it("never cuts inside a surrogate pair, nor leaves trailing punctuation after the cut", () => {
    const astral = taskTitleKey(`${"a".repeat(TITLE_KEY_MAX_LENGTH - 1)}😀`);
    expect(astral).toBe("a".repeat(TITLE_KEY_MAX_LENGTH - 1));
    expect(taskTitleKey(`${"a".repeat(TITLE_KEY_MAX_LENGTH - 2)}! more`)).toBe("a".repeat(TITLE_KEY_MAX_LENGTH - 2));
  });
});

describe("ruleForCadence", () => {
  it("repeats on the cadence with no weekdays", () => {
    expect(ruleForCadence({ freq: "weekly", interval: 2 })).toEqual({ freq: "weekly", interval: 2, byWeekday: null });
  });
});
