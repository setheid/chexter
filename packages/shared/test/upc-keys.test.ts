import { describe, expect, it } from "vitest";

import { sameUpc, upcKeys } from "../src/purchases";

// Invented codes. Check digits worked by hand (GS1: from the right, the body's
// digits weigh 3, 1, 3, …):
// - "012345678905": the body 01234567890 sums to 85, so 5 is its check digit.
// - "00012345678905": the body 0001234567890 sums to 85, so 5 is too.
// - "0123456789050": the body 012345678905 sums to 110, so 0 is valid. It's
//   13 digits, Kroger's own form, so it keeps one key.
describe("upcKeys", () => {
  it("zero-pads a PLU and any code up to 13 digits", () => {
    expect(upcKeys("4011")).toEqual(["0000000004011"]);
    expect(upcKeys("94011")).toEqual(["0000000094011"]);
    expect(upcKeys("0000000004011")).toEqual(["0000000004011"]);
  });

  it("keys a 12-digit code with a valid check digit only without it", () => {
    expect(upcKeys("012345678905")).toEqual(["0001234567890"]);
  });

  it("keeps a 12-digit code without a valid check digit as it is", () => {
    expect(upcKeys("012345678901")).toEqual(["0012345678901"]);
  });

  it("keys a 14-digit code with a valid check digit only without it", () => {
    expect(upcKeys("00012345678905")).toEqual(["0001234567890"]);
  });

  it("drops a 14-digit code's leading zero when its last digit isn't a check digit", () => {
    expect(upcKeys("00012345678901")).toEqual(["0012345678901"]);
  });

  it("keeps a 14-digit code with neither as itself, which matches only itself", () => {
    expect(upcKeys("12345678901234")).toEqual(["12345678901234"]);
  });

  it("never drops a 13-digit code's last digit, even when it happens to be a valid check digit", () => {
    expect(upcKeys("0123456789050")).toEqual(["0123456789050"]);
  });

  it("has no keys for a code that isn't all digits", () => {
    expect(upcKeys("")).toEqual([]);
    expect(upcKeys("12-34")).toEqual([]);
    expect(upcKeys("ABC123")).toEqual([]);
  });

  it("ignores spaces around a code", () => {
    expect(upcKeys(" 4011 ")).toEqual(["0000000004011"]);
  });
});

describe("sameUpc", () => {
  it("matches a receipt's PLU, UPC-A and GTIN-14 to Kroger's 13-digit form", () => {
    expect(sameUpc("4011", "0000000004011")).toBe(true);
    expect(sameUpc("012345678905", "0001234567890")).toBe(true);
    expect(sameUpc("00012345678905", "0001234567890")).toBe(true);
    expect(sameUpc("012345678905", "00012345678905")).toBe(true);
  });

  it("doesn't match different products", () => {
    expect(sameUpc("4011", "4012")).toBe(false);
    expect(sameUpc("0123456789050", "0012345678905")).toBe(false);
    // Padded with its check digit, a UPC-A reads as another product's Kroger code.
    expect(sameUpc("012345678905", "0012345678905")).toBe(false);
    expect(sameUpc("00012345678905", "0012345678905")).toBe(false);
    expect(sameUpc("abc", "abc")).toBe(false);
  });
});
