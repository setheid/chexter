import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { KNOWN_VIOLATIONS } from "./known-violations";

/**
 * The scan reports a known violation that stopped occurring, but only for a
 * state it scans. An entry whose state was renamed or dropped from
 * views.spec.ts would never be looked up, so this checks every entry's state
 * against the names the spec passes to checkState, from source.
 */

const spec = readFileSync(new URL("./views.spec.ts", import.meta.url), "utf8");

// checkState(page, "name") calls, and the `state: "name"` table of signup screens.
const scanned = new Set(
  [...spec.matchAll(/checkState\(\s*\w+,\s*"([^"]+)"|\bstate:\s*"([^"]+)"/g)].map((m) => (m[1] ?? m[2])!),
);

describe("known-violations.ts", () => {
  it("finds the states views.spec.ts scans", () => {
    expect(scanned.size).toBeGreaterThan(10);
  });

  it.each(KNOWN_VIOLATIONS.map((entry) => [entry.rule, entry.state] as const))(
    "%s on %s names a scanned state",
    (_rule, state) => {
      expect(scanned).toContain(state);
    },
  );
});
