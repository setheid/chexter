import { describe, expect, it } from "vitest";

import { clampLimit, untilAborted } from "../src/lib/adapters/kroger/util";

describe("untilAborted", () => {
  it("handles the promise's later rejection when the signal had already aborted", async () => {
    const controller = new AbortController();
    controller.abort(new Error("gone"));
    const late = new Promise<never>((_resolve, reject) => setTimeout(() => reject(new Error("late failure")), 1));
    await expect(untilAborted(late, controller.signal)).rejects.toThrow("gone");
    // An unhandled rejection here would fail the run.
    await new Promise((r) => setTimeout(r, 10));
  });

  it("resolves with the promise when the signal doesn't abort", async () => {
    expect(await untilAborted(Promise.resolve(7), new AbortController().signal)).toBe(7);
  });
});

describe("clampLimit", () => {
  it("truncates and caps a number, and falls back for anything else", () => {
    expect(clampLimit(undefined, 10, 200)).toBe(10);
    expect(clampLimit(Number.NaN, 10, 200)).toBe(10);
    expect(clampLimit(Infinity, 10, 200)).toBe(10);
    expect(clampLimit(0, 10, 200)).toBe(1);
    expect(clampLimit(7.9, 10, 200)).toBe(7);
    expect(clampLimit(500, 10, 200)).toBe(200);
  });
});
