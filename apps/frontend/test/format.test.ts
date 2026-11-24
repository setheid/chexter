import { afterEach, describe, expect, it, vi } from "vitest";

import { formatDueLabel } from "../src/lib/format";

describe("formatDueLabel", () => {
  // Puts TZ back as it was, deleting it if it was unset (assigning undefined
  // back would leave the string "undefined", which reads as UTC).
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(["America/Chicago", "America/Los_Angeles", "Pacific/Auckland"])(
    "shows the stored calendar date in %s",
    (zone) => {
      vi.stubEnv("TZ", zone);
      // Read in local time, Chicago and Los Angeles would show Nov 22.
      const expected = new Date(2026, 10, 23).toLocaleDateString(undefined, { month: "short", day: "numeric" });
      expect(formatDueLabel("2026-11-23T00:00:00.000Z")).toBe(expected);
    },
  );

  it("labels a stored value with a time of day by its first ten characters, as the board groups it", () => {
    vi.stubEnv("TZ", "Pacific/Auckland");
    const expected = new Date(2026, 10, 23).toLocaleDateString(undefined, { month: "short", day: "numeric" });
    expect(formatDueLabel("2026-11-23T22:30:00.000Z")).toBe(expected);
  });

  it("says when there is no due date", () => {
    expect(formatDueLabel(null)).toBe("No due date");
  });
});
