import { afterEach, describe, expect, it, vi } from "vitest";

import {
  addDays,
  addMonthsClamped,
  dayInZone,
  dayToIso,
  daySchema,
  deriveDueGroup,
  dueDateSchema,
  dueDay,
  localDay,
  mondayOf,
  weekdayOf,
  type Todo,
} from "../src";

// West of UTC by 6 hours, west by 8, and east by 13 (NZDT in November).
// Node applies a change to TZ at once, so one file covers them all.
const ZONES = ["America/Chicago", "America/Los_Angeles", "Pacific/Auckland"] as const;

// unstubAllEnvs puts TZ back as it was, deleting it if it was unset. Assigning
// an unset value back would set it to the string "undefined", which reads as UTC.
afterEach(() => {
  vi.unstubAllEnvs();
});

function todo(overrides: Partial<Todo>): Todo {
  return {
    id: "507f1f77bcf86cd799439011",
    title: "Water plants",
    notes: null,
    bucketId: null,
    status: "active",
    isFlagged: false,
    source: "manual",
    dueDate: null,
    recurrence: null,
    priorityOrder: 0,
    completedAt: null,
    createdAt: "2026-11-01T00:00:00.000Z",
    updatedAt: "2026-11-01T00:00:00.000Z",
    ...overrides,
  };
}

describe.each(ZONES)("in %s", (zone) => {
  // Local moments on Nov 23 2026, built after the zone is set.
  const at = (hours: number, minutes = 0) => {
    vi.stubEnv("TZ", zone);
    return new Date(2026, 10, 23, hours, minutes);
  };

  describe("deriveDueGroup", () => {
    const dueOn = (day: string) => todo({ dueDate: dayToIso(day) });

    it.each([
      ["just after midnight", 0, 5],
      ["at noon", 12, 0],
      ["just before midnight", 23, 55],
    ])("a task due Nov 23 is today %s", (_when, hours, minutes) => {
      const today = localDay(at(hours, minutes));
      expect(deriveDueGroup(dueOn("2026-11-23"), today)).toBe("today");
      expect(deriveDueGroup(dueOn("2026-11-22"), today)).toBe("overdue");
      expect(deriveDueGroup(dueOn("2026-11-24"), today)).toBe("upcoming");
    });

    it("reads a stored due date with a time of day by its first ten characters", () => {
      const today = localDay(at(9));
      expect(deriveDueGroup(todo({ dueDate: "2026-11-23T22:30:00.000Z" }), today)).toBe("today");
      expect(deriveDueGroup(todo({ dueDate: "2026-11-22T23:59:59.000Z" }), today)).toBe("overdue");
    });

    it("keeps completed and undated tasks in their own groups", () => {
      const now = at(9);
      expect(deriveDueGroup(todo({ dueDate: null }), localDay(now))).toBe("none");
      expect(
        deriveDueGroup(
          todo({ dueDate: dayToIso("2026-11-20"), status: "completed", completedAt: now.toISOString() }),
          localDay(now),
        ),
      ).toBe("completed");
    });
  });

  describe("localDay", () => {
    it("is the local calendar date, not the UTC one", () => {
      expect(localDay(at(0, 5))).toBe("2026-11-23");
      expect(localDay(at(23, 55))).toBe("2026-11-23");
    });
  });

  describe("day arithmetic", () => {
    it("doesn't depend on the zone or its DST changes", () => {
      vi.stubEnv("TZ", zone);
      // US DST starts Mar 8 2026 and ends Nov 1; New Zealand's ends Apr 5 and starts Sep 27.
      expect(addDays("2026-03-07", 1)).toBe("2026-03-08");
      expect(addDays("2026-03-08", 1)).toBe("2026-03-09");
      expect(addDays("2026-10-31", 2)).toBe("2026-11-02");
      expect(addDays("2026-04-04", 2)).toBe("2026-04-06");
      expect(addDays("2026-09-26", 2)).toBe("2026-09-28");
      expect(weekdayOf("2026-11-23")).toBe(1);
      expect(mondayOf("2026-11-29")).toBe("2026-11-23");
    });
  });
});

describe("dueDay and dayToIso", () => {
  it("round-trip a day through its stored form", () => {
    expect(dayToIso("2026-11-23")).toBe("2026-11-23T00:00:00.000Z");
    expect(dueDay(dayToIso("2026-11-23"))).toBe("2026-11-23");
    expect(dueDay("2026-11-23T18:45:00.000Z")).toBe("2026-11-23");
  });

  it("match what the composer sent before (new Date of a date-only string)", () => {
    expect(dayToIso("2026-11-23")).toBe(new Date("2026-11-23").toISOString());
  });
});

describe("dayInZone", () => {
  it("takes an instant's calendar date in the zone, whatever this machine's zone", () => {
    expect(dayInZone("2026-12-02T04:59:59.999Z", "America/New_York")).toBe("2026-12-01");
    expect(dayInZone("2026-12-02T05:00:00.000Z", "America/New_York")).toBe("2026-12-02");
    expect(dayInZone("2026-12-02T07:59:59Z", "America/Los_Angeles")).toBe("2026-12-01");
    expect(dayInZone("2026-12-02T07:59:59Z", "America/New_York")).toBe("2026-12-02");
    expect(dayInZone(new Date("2026-12-01T23:00:00Z"), "Pacific/Auckland")).toBe("2026-12-02");
    // Summer time: New York is UTC-4 in July.
    expect(dayInZone("2026-07-04T03:59:59.999Z", "America/New_York")).toBe("2026-07-03");
  });

  it("refuses a zone Intl doesn't know", () => {
    expect(() => dayInZone("2026-12-02T00:00:00Z", "Example/Nowhere")).toThrow(RangeError);
  });
});

describe("addDays", () => {
  it.each([
    ["2026-11-23", 7, "2026-11-30"],
    ["2026-11-30", 1, "2026-12-01"],
    ["2026-12-31", 1, "2027-01-01"],
    ["2027-01-01", -1, "2026-12-31"],
    ["2028-02-28", 1, "2028-02-29"],
    ["2027-02-28", 1, "2027-03-01"],
    ["2026-11-23", 0, "2026-11-23"],
    ["2026-11-23", 365, "2027-11-23"],
  ])("%s + %i is %s", (day, n, expected) => {
    expect(addDays(day, n)).toBe(expected);
  });

  it("counts years 0 to 99 as themselves, not as 1900 to 1999", () => {
    expect(addDays("0050-01-01", 1)).toBe("0050-01-02");
    expect(addDays("0099-12-31", 1)).toBe("0100-01-01");
    expect(addDays("0000-03-01", -1)).toBe("0000-02-29");
  });

  it("refuses a day that isn't a calendar date", () => {
    expect(() => addDays("2026-02-30", 1)).toThrow(RangeError);
    expect(() => addDays("2026-11-23T00:00:00.000Z", 1)).toThrow(RangeError);
  });
});

describe("addMonthsClamped", () => {
  it.each([
    ["2026-01-31", 1, 31, "2026-02-28"],
    ["2026-02-28", 1, 31, "2026-03-31"],
    ["2026-01-31", 2, 31, "2026-03-31"],
    ["2028-01-31", 1, 31, "2028-02-29"],
    ["2028-02-29", 12, 29, "2029-02-28"],
    ["2026-11-15", 1, 15, "2026-12-15"],
    ["2026-12-15", 1, 15, "2027-01-15"],
    ["2026-11-30", 3, 30, "2027-02-28"],
    ["2027-03-31", -1, 31, "2027-02-28"],
    ["2026-04-30", 1, 30, "2026-05-30"],
    ["0050-01-31", 1, 31, "0050-02-28"],
    ["0099-12-15", 1, 15, "0100-01-15"],
  ])("%s plus %i months on day %i is %s", (day, n, dayOfMonth, expected) => {
    expect(addMonthsClamped(day, n, dayOfMonth)).toBe(expected);
  });
});

describe("weekdayOf and mondayOf", () => {
  it.each([
    ["2026-11-22", 0, "2026-11-16"],
    ["2026-11-23", 1, "2026-11-23"],
    ["2026-11-25", 3, "2026-11-23"],
    ["2026-11-28", 6, "2026-11-23"],
    ["2027-01-01", 5, "2026-12-28"],
  ])("%s is weekday %i, in the week of %s", (day, weekday, monday) => {
    expect(weekdayOf(day)).toBe(weekday);
    expect(mondayOf(day)).toBe(monday);
  });
});

describe("daySchema", () => {
  it("accepts a calendar date and refuses anything else", () => {
    expect(daySchema.safeParse("2026-11-23").success).toBe(true);
    expect(daySchema.safeParse("2028-02-29").success).toBe(true);
    expect(daySchema.safeParse("0050-01-01").success).toBe(true);
    expect(daySchema.safeParse("2027-02-29").success).toBe(false);
    expect(daySchema.safeParse("2026-13-01").success).toBe(false);
    expect(daySchema.safeParse("2026-11-23T00:00:00.000Z").success).toBe(false);
    expect(daySchema.safeParse("11/23/2026").success).toBe(false);
  });
});

describe("dueDateSchema", () => {
  it("accepts only a calendar date's UTC midnight, as dayToIso writes it", () => {
    expect(dueDateSchema.safeParse(dayToIso("2026-11-23")).success).toBe(true);
    expect(dueDateSchema.safeParse(dayToIso("2028-02-29")).success).toBe(true);
    expect(dueDateSchema.safeParse("2026-11-22T11:00:00.000Z").success).toBe(false);
    expect(dueDateSchema.safeParse("2026-11-23T00:00:00Z").success).toBe(false);
    expect(dueDateSchema.safeParse("2026-11-23T00:00:00.000+13:00").success).toBe(false);
    expect(dueDateSchema.safeParse("2027-02-29T00:00:00.000Z").success).toBe(false);
    expect(dueDateSchema.safeParse("2026-11-23").success).toBe(false);
  });
});
