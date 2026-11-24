import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { msUntilLocalMidnight, useToday } from "../src/hooks/useToday";

describe("useToday", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("moves to the next day when local midnight passes while the app is open", () => {
    vi.setSystemTime(new Date(2026, 10, 23, 23, 59, 30));
    const { result } = renderHook(() => useToday());
    expect(result.current).toBe("2026-11-23");

    act(() => {
      vi.advanceTimersByTime(20_000);
    });
    expect(result.current).toBe("2026-11-23");

    act(() => {
      vi.advanceTimersByTime(15_000);
    });
    expect(result.current).toBe("2026-11-24");

    // And again the night after.
    act(() => {
      vi.advanceTimersByTime(24 * 60 * 60 * 1000);
    });
    expect(result.current).toBe("2026-11-25");
  });

  it("checks again when the page comes back into view, in case its timer was held", () => {
    vi.setSystemTime(new Date(2026, 10, 23, 22, 0));
    const { result } = renderHook(() => useToday());
    expect(result.current).toBe("2026-11-23");

    // The clock moves on without the timer firing, as in a frozen background tab.
    vi.setSystemTime(new Date(2026, 10, 24, 7, 0));
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(result.current).toBe("2026-11-24");
  });
});

describe("msUntilLocalMidnight", () => {
  it("counts to the next local midnight", () => {
    expect(msUntilLocalMidnight(new Date(2026, 10, 23, 23, 59, 0))).toBe(60_000);
  });
});
