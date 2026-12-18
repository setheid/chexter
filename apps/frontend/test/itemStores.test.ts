import { describe, expect, it } from "vitest";

import type { ItemSetting } from "@todo-app/shared/item-settings";

import { defaultStoreName, itemStores } from "../src/lib/itemStores";

function setting(itemKey: string, fields: Partial<ItemSetting> = {}): ItemSetting {
  return {
    itemKey,
    store: null,
    mergeInto: null,
    displayName: null,
    productTypeKey: null,
    distinctFrom: [],
    products: [],
    updatedAt: "2026-11-24T00:00:00.000Z",
    ...fields,
  };
}

describe("itemStores", () => {
  it("finds a task title's store by its item key, as generation keys the line", () => {
    const stores = itemStores([setting("chicken thigh", { store: "Costco" })]);

    expect(stores.storeOf("Chicken thighs")).toBe("Costco");
    expect(stores.storeOf("2 lbs boneless chicken thighs, diced")).toBe("Costco");
    expect(stores.keyOf("Chicken thighs")).toBe("chicken thigh");
  });

  it("gives null for an item with no store, or with no setting: Kroger", () => {
    const stores = itemStores([setting("milk")]);

    expect(stores.storeOf("Milk")).toBeNull();
    expect(stores.storeOf("Bread")).toBeNull();
  });

  it("counts King Soopers and Kroger's other names as Kroger: no label", () => {
    const stores = itemStores([setting("milk", { store: "King Soopers" }), setting("egg", { store: "kroger" })]);

    expect(stores.storeOf("Milk")).toBeNull();
    expect(stores.storeOf("Eggs")).toBeNull();
  });

  it("keys a title that names no item by its trimmed, lowercased self", () => {
    const stores = itemStores([setting("2 lbs", { store: "Aldi" })]);
    expect(stores.storeOf(" 2 LBS ")).toBe("Aldi");
  });

  it("follows the user's merges to the item purchases count under, as the server does", () => {
    const stores = itemStores([
      setting("sriracha", { mergeInto: "hot sauce", store: "Aldi" }),
      setting("hot sauce", { store: "Costco" }),
    ]);

    expect(stores.keyOf("Sriracha")).toBe("hot sauce");
    expect(stores.storeOf("Sriracha")).toBe("Costco");
    expect(stores.storeOfKey("sriracha")).toBe("Costco");
  });

  it("follows a chain left by an interrupted save, and stops at a loop", () => {
    const chain = itemStores([
      setting("a", { mergeInto: "b" }),
      setting("b", { mergeInto: "c" }),
      setting("c", { store: "Costco" }),
    ]);
    expect(chain.keyOf("a")).toBe("c");
    expect(chain.storeOf("a")).toBe("Costco");

    const loop = itemStores([setting("a", { mergeInto: "b" }), setting("b", { mergeInto: "a" })]);
    expect(loop.keyOf("a")).toBe("b");
  });

  it("suggests Kroger first, then each store used once, A to Z", () => {
    const stores = itemStores([
      setting("milk", { store: "Trader Joe's" }),
      setting("egg", { store: "Aldi" }),
      setting("bread", { store: "trader joes" }),
      setting("rice", { store: "Ralphs" }),
      setting("tea"),
    ]);

    expect(stores.stores).toEqual(["Kroger", "Aldi", "Trader Joe's"]);
    expect(stores.kroger).toBe(true);
  });

  it("with Kroger off, suggests only the stores used, and an item with none is at the usual store", () => {
    const stores = itemStores([setting("milk", { store: "Aldi" }), setting("tea")], false);

    expect(stores.stores).toEqual(["Aldi"]);
    expect(stores.kroger).toBe(false);
    expect(stores.storeOf("Tea")).toBeNull();
    expect(defaultStoreName(stores.kroger)).toBe("your usual store");
    expect(defaultStoreName(true)).toBe("Kroger");
  });
});
