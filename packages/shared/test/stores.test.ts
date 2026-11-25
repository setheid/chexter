import { describe, expect, it } from "vitest";

import * as shared from "../src/index";
import { storeNameSchema, updateItemSettingRequestSchema } from "../src/item-settings";
import { addPurchaseRequestSchema } from "../src/purchases";
import { isKroger, KROGER_STORE_NAMES, savedStore, storeKey } from "../src/stores";

describe("storeKey", () => {
  it("compares store names without case, apostrophes or punctuation", () => {
    expect(storeKey("Trader Joe's")).toBe("trader joes");
    expect(storeKey("  TRADER JOE’S ")).toBe("trader joes");
    expect(storeKey("Pick 'n Save")).toBe("pick n save");
    expect(storeKey("Fred-Meyer")).toBe("fred meyer");
    expect(storeKey("H-E-B")).toBe("h e b");
  });
});

describe("savedStore", () => {
  it("is the trimmed store, or null when it's empty or Kroger by any name, as storeNameSchema saves it", () => {
    expect(savedStore(" Costco ")).toBe("Costco");
    expect(savedStore("Fred Meyer")).toBeNull();
    expect(savedStore("   ")).toBeNull();
    expect(savedStore(null)).toBeNull();
    expect(savedStore(undefined)).toBeNull();
    for (const name of [" Costco ", "Fred Meyer", "kroger"]) {
      expect(storeNameSchema.parse(name)).toBe(savedStore(name));
    }
  });
});

describe("isKroger", () => {
  it("knows every Kroger name, in any case, punctuation or spacing", () => {
    for (const name of KROGER_STORE_NAMES) {
      for (const typed of [name, name.toLowerCase(), name.toUpperCase(), name.replace(/[^a-zA-Z0-9 ]/g, "")]) {
        expect(isKroger(typed), typed).toBe(true);
      }
      expect(isKroger(name.replace(/ /g, "")), name).toBe(true);
    }
    expect(isKroger("King Soopers")).toBe(true);
    expect(isKroger("PicknSave")).toBe(true);
    expect(isKroger("JayC")).toBe(true);
  });

  it("doesn't take another store for Kroger", () => {
    for (const name of ["Costco", "Trader Joe's", "Walmart", "Aldi", "Krogers Pharmacy", ""]) {
      expect(isKroger(name), name).toBe(false);
    }
  });

  it("leaves out Kroger banners whose names another store could have", () => {
    for (const name of ["City Market", "Metro Market", "Pay Less", "Food 4 Less", "Food4Less", "Foods Co"]) {
      expect(isKroger(name), name).toBe(false);
    }
  });
});

describe("storeNameSchema", () => {
  it("trims a store, and saves Kroger under any of its names as null", () => {
    expect(storeNameSchema.parse("  Costco ")).toBe("Costco");
    expect(storeNameSchema.parse("king soopers")).toBeNull();
    expect(storeNameSchema.parse(null)).toBeNull();
  });

  it("refuses an empty or overlong store", () => {
    expect(storeNameSchema.safeParse("   ").success).toBe(false);
    expect(storeNameSchema.safeParse("x".repeat(61)).success).toBe(false);
  });
});

describe("updateItemSettingRequestSchema", () => {
  it("needs an item key and refuses unknown fields", () => {
    expect(updateItemSettingRequestSchema.safeParse({ store: "Costco" }).success).toBe(false);
    expect(updateItemSettingRequestSchema.safeParse({ itemKey: "milk", status: "x" }).success).toBe(false);
    expect(updateItemSettingRequestSchema.parse({ itemKey: " milk ", store: "Ralphs" })).toEqual({
      itemKey: "milk",
      store: null,
    });
  });
});

describe("addPurchaseRequestSchema", () => {
  it("refuses a purchase in the future, past a day's allowance for zones east of UTC", () => {
    const hoursAhead = (hours: number) => new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();

    expect(addPurchaseRequestSchema.safeParse({ name: "Milk", at: hoursAhead(13) }).success).toBe(true);
    expect(addPurchaseRequestSchema.safeParse({ name: "Milk", at: hoursAhead(25) }).success).toBe(false);
  });
});

describe("the ledger's contracts", () => {
  it("aren't exported from the package index, so the entry chunk doesn't carry their schemas", () => {
    expect("isKroger" in shared).toBe(true);
    expect("itemSettingSchema" in shared).toBe(false);
    expect("purchaseItemSchema" in shared).toBe(false);
  });
});
