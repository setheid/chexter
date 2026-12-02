import { describe, expect, it } from "vitest";

import { isStoreRecord, parseList, parseOne, parseProduct, parseStore } from "../src/lib/adapters/kroger/parse";

// Hand-written records in the API's documented shape. Invented values only.
function rawStore(overrides: Record<string, unknown> = {}) {
  return {
    locationId: "00000001",
    chain: "EXAMPLE",
    name: "Example Market ®  Downtown ",
    address: { addressLine1: "100 Example St", city: "Exampleton", state: "OH", zipCode: "00001", county: "X" },
    geolocation: { latitude: 1, longitude: 2 },
    hours: { timezone: "America/New_York", gmtOffset: "(UTC-05:00)", open24: false },
    departments: [
      { departmentId: "01", name: "Example Department" },
      { departmentId: "02", name: "Pickup" },
    ],
    ...overrides,
  };
}

function rawProduct(overrides: Record<string, unknown> = {}) {
  return {
    productId: "0000000000001",
    upc: "0000000000001",
    brand: "Examplefarm",
    description: "Examplefarm® Boneless  Chicken Thighs ",
    categories: ["Example Meat", 7],
    organicClaimName: "Example organic claim",
    manufacturerDeclarations: ["Example Declaration", null],
    allergens: [{ name: "Example Wheat", levelOfContainmentName: "Contains", extra: 1 }, { name: "No level" }],
    snapEligible: true,
    aisleLocations: [{ number: "1" }],
    items: [
      {
        itemId: "0000000000001",
        size: "1.5 lb",
        soldBy: "UNIT",
        inventory: { stockLevel: "HIGH" },
        fulfillment: { curbside: true, delivery: false, inStore: true, shipToHome: false },
        price: {
          regular: 5.99,
          promo: 3.99,
          effectiveDate: { value: "2026-11-25T05:00:00.000Z" },
          expirationDate: { value: "2026-12-02T04:59:59.999Z" },
        },
        nationalPrice: { regular: 6.49 },
      },
    ],
    ...overrides,
  };
}

describe("parseStore", () => {
  it("keeps Kroger's strings unchanged and drops the fields the app doesn't use", () => {
    expect(parseStore(rawStore())).toEqual({
      locationId: "00000001",
      chain: "EXAMPLE",
      name: "Example Market ®  Downtown ",
      address: { addressLine1: "100 Example St", city: "Exampleton", state: "OH", zipCode: "00001" },
      timezone: "America/New_York",
      pickup: true,
    });
  });

  it("makes a missing or unknown time zone null", () => {
    expect(parseStore(rawStore({ hours: {} }))?.timezone).toBeNull();
    expect(parseStore(rawStore({ hours: undefined }))?.timezone).toBeNull();
    expect(parseStore(rawStore({ hours: { timezone: "Not/AZone" } }))?.timezone).toBeNull();
    expect(parseStore(rawStore({ hours: { timezone: 5 } }))?.timezone).toBeNull();
  });

  it("reads pickup from a department named Pickup, and leaves it unknown without departments", () => {
    expect(
      parseStore(rawStore({ departments: [{ name: "Example Department" }, { name: "pickup lockers" }] }))?.pickup,
    ).toBe(false);
    expect(parseStore(rawStore({ departments: [] }))?.pickup).toBeNull();
    expect(parseStore(rawStore({ departments: undefined }))?.pickup).toBeNull();
  });

  it("tells a store from a facility by its departments", () => {
    expect(isStoreRecord(rawStore())).toBe(true);
    expect(isStoreRecord(rawStore({ departments: [] }))).toBe(false);
    expect(isStoreRecord(rawStore({ departments: undefined }))).toBe(false);
    expect(isStoreRecord(null)).toBe(false);
  });

  it("skips a store missing a required field or with a malformed id", () => {
    expect(parseStore(rawStore({ name: undefined }))).toBeNull();
    expect(parseStore(rawStore({ address: { city: "Exampleton" } }))).toBeNull();
    expect(parseStore(rawStore({ locationId: "123" }))).toBeNull();
    expect(parseStore(rawStore({ locationId: "0000-001" }))).toBeNull();
    expect(parseStore(rawStore({ locationId: "0000AB01" }))).toBeNull();
    expect(parseStore("not a record")).toBeNull();
  });
});

describe("parseProduct", () => {
  it("maps a full record, keeping strings unchanged", () => {
    expect(parseProduct(rawProduct())).toEqual({
      productId: "0000000000001",
      upc: "0000000000001",
      brand: "Examplefarm",
      description: "Examplefarm® Boneless  Chicken Thighs ",
      categories: ["Example Meat"],
      size: "1.5 lb",
      soldBy: "UNIT",
      price: {
        regular: 5.99,
        promo: 3.99,
        effectiveAt: "2026-11-25T05:00:00.000Z",
        expiresAt: "2026-12-02T04:59:59.999Z",
      },
      stockLevel: "HIGH",
      fulfillment: { curbside: true, delivery: false, inStore: true, shipToHome: false },
      labels: {
        organicClaim: "Example organic claim",
        nonGmoClaim: null,
        declarations: ["Example Declaration"],
        allergens: [{ name: "Example Wheat", level: "Contains" }],
      },
    });
  });

  it("makes an absent promo null, and treats a zero promo the same", () => {
    const item = (price: object) => rawProduct({ items: [{ size: "1 lb", price }] });
    expect(parseProduct(item({ regular: 2.5 }))?.price).toEqual({
      regular: 2.5,
      promo: null,
      effectiveAt: null,
      expiresAt: null,
    });
    expect(parseProduct(item({ regular: 2.5, promo: 0 }))?.price?.promo).toBeNull();
  });

  it("has no price when no item carries one, as without a store", () => {
    const product = parseProduct(rawProduct({ items: [{ size: "1 lb", soldBy: "UNIT" }] }));
    expect(product?.price).toBeNull();
    expect(product?.size).toBe("1 lb");
    expect(parseProduct(rawProduct({ items: undefined }))).toMatchObject({ price: null, size: null, soldBy: null });
  });

  it("takes the price, and the size with it, from the first item that has one", () => {
    const product = parseProduct(
      rawProduct({
        items: [
          { size: "unpriced size", price: { regular: 0 } },
          { size: "priced size", soldBy: "WEIGHT", price: { regular: 3.49 } },
          { size: "third", price: { regular: 9.99 } },
        ],
      }),
    );
    expect(product).toMatchObject({ size: "priced size", soldBy: "WEIGHT", price: { regular: 3.49 } });
  });

  it("makes dates that don't parse null, and leaves the rest of the price alone", () => {
    const product = parseProduct(
      rawProduct({
        items: [
          {
            price: {
              regular: 4,
              promo: 3,
              effectiveDate: { value: "not a date" },
              expirationDate: "2026-12-02T04:59:59.999Z",
            },
          },
        ],
      }),
    );
    expect(product?.price).toEqual({ regular: 4, promo: 3, effectiveAt: null, expiresAt: null });
  });

  it("makes a missing brand, stock level or partial fulfillment null", () => {
    const product = parseProduct(
      rawProduct({ brand: undefined, items: [{ fulfillment: { curbside: true }, inventory: {} }] }),
    );
    expect(product).toMatchObject({ brand: null, stockLevel: null, fulfillment: null });
  });

  it("skips a product without an id, a UPC or a description", () => {
    expect(parseProduct(rawProduct({ productId: undefined }))).toBeNull();
    expect(parseProduct(rawProduct({ upc: 12 }))).toBeNull();
    expect(parseProduct(rawProduct({ description: undefined }))).toBeNull();
    expect(parseProduct(null)).toBeNull();
  });
});

describe("parseList and parseOne", () => {
  it("parses each record on its own and counts the ones skipped", () => {
    const body = { data: [rawProduct(), { productId: "broken" }, rawProduct({ productId: "2" })], meta: {} };
    const { records, skipped } = parseList(body, parseProduct);
    expect(records.map((p) => p.productId)).toEqual(["0000000000001", "2"]);
    expect(skipped).toBe(1);
  });

  it("drops records the filter rejects without counting them as skipped", () => {
    const body = { data: [rawStore(), rawStore({ locationId: "00000002", departments: [] }), { locationId: "x" }] };
    const { records, skipped } = parseList(body, parseStore, isStoreRecord);
    expect(records.map((s) => s.locationId)).toEqual(["00000001"]);
    expect(skipped).toBe(0);
  });

  it("reads nothing from a body without a data list", () => {
    expect(parseList({ errors: { reason: "x" } }, parseProduct)).toEqual({ records: [], skipped: 0 });
    expect(parseList(null, parseStore)).toEqual({ records: [], skipped: 0 });
  });

  it("reads a single record, counting it as skipped when it doesn't parse", () => {
    expect(parseOne({ data: rawStore() }, parseStore).record?.locationId).toBe("00000001");
    expect(parseOne({ data: { locationId: "x" } }, parseStore)).toEqual({ record: null, skipped: 1 });
    expect(parseOne({}, parseStore)).toEqual({ record: null, skipped: 0 });
  });
});
