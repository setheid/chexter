import { afterEach, describe, expect, it, vi } from "vitest";

import { startOfWeekIso } from "../src/lib/date";

describe("startOfWeekIso", () => {
  // Puts TZ back as it was, deleting it if it was unset.
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("returns the Monday of the current week for a mid-week date", () => {
    // Wednesday, July 1 2026
    expect(startOfWeekIso(new Date("2026-07-01T12:00:00"))).toBe("2026-06-29");
  });

  it("returns the same date when given a Monday", () => {
    expect(startOfWeekIso(new Date("2026-06-29T12:00:00"))).toBe("2026-06-29");
  });

  it("rolls Sunday back to the preceding Monday", () => {
    expect(startOfWeekIso(new Date("2026-07-05T12:00:00"))).toBe("2026-06-29");
  });

  it("does not shift the date across a UTC day boundary in a negative-offset timezone", () => {
    vi.stubEnv("TZ", "Pacific/Midway"); // UTC-11
    // Local time Monday 00:30 is still Sunday 11:30 UTC.
    const monday0030Local = new Date("2026-06-29T11:30:00Z");
    expect(startOfWeekIso(monday0030Local)).toBe("2026-06-29");
  });

  it("does not shift the date across a UTC day boundary in a positive-offset timezone", () => {
    vi.stubEnv("TZ", "Pacific/Kiritimati"); // UTC+14
    // Local time Monday 23:30 is already Tuesday 09:30 UTC.
    const monday2330Local = new Date("2026-06-29T09:30:00Z");
    expect(startOfWeekIso(monday2330Local)).toBe("2026-06-29");
  });
});
