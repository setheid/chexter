import { describe, expect, it } from "vitest";

import { followMerges, MAX_MERGE_HOPS, mergeTargetOf } from "../src/item-merges";

const settings = (merges: Record<string, string | null>) => (key: string) =>
  key in merges ? { mergeInto: merges[key] } : undefined;

describe("mergeTargetOf", () => {
  it("is the item merged into, or null for none or empty", () => {
    expect(mergeTargetOf({ mergeInto: "hot sauce" })).toBe("hot sauce");
    expect(mergeTargetOf({ mergeInto: "" })).toBeNull();
    expect(mergeTargetOf({ mergeInto: null })).toBeNull();
    expect(mergeTargetOf(null)).toBeNull();
    expect(mergeTargetOf(undefined)).toBeNull();
  });
});

describe("followMerges", () => {
  it("is the item itself with no merge, else the item it merges into", () => {
    expect(followMerges("milk", settings({}))).toBe("milk");
    expect(followMerges("sriracha", settings({ sriracha: "hot sauce" }))).toBe("hot sauce");
  });

  it("follows a chain, at most MAX_MERGE_HOPS long", () => {
    expect(followMerges("a", settings({ a: "b", b: "c" }))).toBe("c");
    const long = settings({ a: "b", b: "c", c: "d", d: "e", e: "f" });
    expect(MAX_MERGE_HOPS).toBe(4);
    expect(followMerges("a", long)).toBe("e");
  });

  it("stops before an item it has seen, so a loop always ends at the same item", () => {
    expect(followMerges("a", settings({ a: "b", b: "a" }))).toBe("b");
    expect(followMerges("a", settings({ a: "a" }))).toBe("a");
  });
});
