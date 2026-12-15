import { describe, expect, it } from "vitest";

import {
  familiarityLabel,
  formatMinutes,
  ideaMeta,
  planDayLabel,
  refreshesLabel,
  resetDayLabel,
} from "../src/lib/ideaFormat";

describe("the ideas row's words", () => {
  it("formats an idea's time", () => {
    expect(formatMinutes(35)).toBe("35 min");
    expect(formatMinutes(60)).toBe("1 hr");
    expect(formatMinutes(75)).toBe("1 hr 15 min");
    expect(formatMinutes(225)).toBe("3 hr 45 min");
    expect(ideaMeta({ cuisine: "middle-eastern", totalMinutes: 50 })).toBe("Middle Eastern · 50 min");
  });

  it("says how many more batches the week has", () => {
    expect(refreshesLabel(2)).toBe("2 more this week");
    expect(refreshesLabel(1)).toBe("1 more this week");
  });

  it("says how many of an idea's ingredients the user buys, and nothing for none", () => {
    expect(familiarityLabel({ bought: 4, of: 5 })).toBe("You buy 4 of these ingredients");
    expect(familiarityLabel({ bought: 1, of: 1 })).toBe("You buy 1 of these ingredients");
    expect(familiarityLabel({ bought: 0, of: 3 })).toBeNull();
  });

  it("names the days of the week Weekly Plan shows, and the day the budget comes back", () => {
    expect(planDayLabel("2026-12-14", 0)).toBe("Monday, Dec 14");
    expect(planDayLabel("2026-12-14", 6)).toBe("Sunday, Dec 20");
    expect(planDayLabel("2026-12-28", 4)).toBe("Friday, Jan 1");
    expect(resetDayLabel("2027-01-01")).toBe("January 1");
  });
});
