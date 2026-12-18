import { describe, expect, it } from "vitest";

import { sameUpc, upcForms, upcKeys } from "../src/purchases";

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

describe("upcForms", () => {
  it("lists every stored form of a product's code, the code itself first", () => {
    expect(upcForms("0001234567890")).toEqual([
      "0001234567890",
      "1234567890",
      "01234567890",
      // 12 digits, and 0 isn't its check digit: Kroger's form with a zero dropped.
      "001234567890",
      "012345678905",
      "00012345678905",
      "00001234567890",
    ]);
    expect(upcForms("012345678905")[0]).toBe("012345678905");
    expect(upcForms("012345678905")).toEqual(expect.arrayContaining(upcForms("0001234567890")));
  });

  it("lists a PLU's padded forms, and not a 12-digit one that is another product's UPC-A", () => {
    const forms = upcForms("4011");
    expect(forms).toEqual(expect.arrayContaining(["4011", "04011", "0000000004011", "00000000004011"]));
    expect(forms.every((form) => sameUpc(form, "4011"))).toBe(true);
    expect(forms.some((form) => form.length === 12)).toBe(sameUpc("000000004011", "4011"));
  });

  it("is only the code for one that keys as itself, and empty for one that isn't digits", () => {
    expect(upcForms("12345678901234")).toEqual(["12345678901234"]);
    expect(upcForms("ABC123")).toEqual([]);
  });

  it("holds exactly the codes of up to 14 digits that are the same product", () => {
    // A fixed pseudo-random sequence, so a failure can be run again.
    let seed = 7;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const randomCode = () => {
      const length = 1 + Math.floor(random() * 14);
      return Array.from({ length }, () => (random() < 0.4 ? "0" : String(Math.floor(random() * 10)))).join("");
    };
    for (let run = 0; run < 2000; run++) {
      const code = randomCode();
      const forms = upcForms(code);
      expect(forms[0]).toBe(code);
      for (const form of forms) expect(sameUpc(form, code), `${form} for ${code}`).toBe(true);
      // Every way a code with the same key can be written (see upcKeys), and a random code.
      const [key] = upcKeys(code);
      const others = [key, key.replace(/^0+/, "") || "0", `0${key}`, key.slice(1), key.slice(2), randomCode()];
      for (let length = 1; length < key.length; length++) others.push(key.slice(-length));
      for (const other of others) {
        if (/^\d{1,14}$/.test(other)) expect(forms.includes(other), `${other} for ${code}`).toBe(sameUpc(other, code));
      }
    }
  });
});
