import { describe, expect, it } from "vitest";

import { findStoresQuerySchema, setKrogerStoreRequestSchema } from "../src/kroger";
import { KROGER_CHAINS } from "../src/kroger-vocabulary";
import { isChoosableKrogerChain, isKroger, KROGER_GENERIC_BANNERS, storeKey } from "../src/stores";

/** The one test that reads Kroger's own strings (open question 7). */
describe("KROGER_CHAINS", () => {
  const generic = new Set(KROGER_GENERIC_BANNERS.map(storeKey));

  it("covers each Kroger-cart chain's banners with isKroger, or names them a generic banner left out on purpose", () => {
    for (const [chain, { banners, krogerCart }] of Object.entries(KROGER_CHAINS)) {
      if (!krogerCart) continue;
      expect(banners.length, chain).toBeGreaterThan(0);
      for (const banner of banners) {
        expect(isKroger(banner) || generic.has(storeKey(banner)), `${chain}: ${banner}`).toBe(true);
      }
    }
  });

  it("never takes a banner whose cart isn't Kroger's for Kroger", () => {
    const others = Object.entries(KROGER_CHAINS).filter(([, chain]) => !chain.krogerCart);
    expect(others.length).toBeGreaterThan(0);
    for (const [chain, { banners }] of others) {
      for (const banner of banners) expect(isKroger(banner), `${chain}: ${banner}`).toBe(false);
    }
  });

  it("generic banners stay out of isKroger", () => {
    for (const banner of KROGER_GENERIC_BANNERS) expect(isKroger(banner), banner).toBe(false);
  });
});

describe("isChoosableKrogerChain", () => {
  it("refuses only the chains whose cart isn't Kroger's, and allows one it doesn't know", () => {
    for (const [chain, { krogerCart }] of Object.entries(KROGER_CHAINS)) {
      expect(isChoosableKrogerChain(chain), chain).toBe(krogerCart);
    }
    expect(isChoosableKrogerChain("EXAMPLE")).toBe(true);
    expect(isChoosableKrogerChain("constructor")).toBe(true);
  });
});

describe("store lookup contracts", () => {
  it("takes a five-digit ZIP, trimmed, and nothing else", () => {
    expect(findStoresQuerySchema.parse({ zip: " 00001 " })).toEqual({ zip: "00001" });
    for (const zip of ["0001", "000001", "0000a", "00001-1234", "", undefined, ["00001", "00002"]]) {
      const parsed = findStoresQuerySchema.safeParse({ zip });
      expect(parsed.success, JSON.stringify(zip)).toBe(false);
    }
    expect(findStoresQuerySchema.safeParse({ zip: "1234" }).error?.issues[0]?.message).toBe("Enter a 5-digit ZIP code");
  });

  it("takes an eight-digit store id and no other field", () => {
    expect(setKrogerStoreRequestSchema.safeParse({ locationId: "00000001" }).success).toBe(true);
    for (const body of [{ locationId: "0000000A" }, { locationId: "1" }, {}, { locationId: "00000001", name: "x" }]) {
      expect(setKrogerStoreRequestSchema.safeParse(body).success, JSON.stringify(body)).toBe(false);
    }
  });
});
