import { krogerProductSchema, krogerStoreSchema } from "@todo-app/shared/kroger";
import { describe, expect, it } from "vitest";

import { FAKE_PRODUCTS, FAKE_STORES } from "../src/lib/adapters/kroger/fake-catalog";
import { FakeKrogerClient, searchWords, storeDayBoundary } from "../src/lib/adapters/kroger/fake";

const NOW = new Date("2026-12-02T15:00:00.000Z"); // 10:00 in New York, 07:00 in Los Angeles

function fake(now = NOW) {
  return new FakeKrogerClient({ now: () => now });
}

describe("fake Kroger catalog", () => {
  it("is invented: example stores, unique 13-digit UPCs, about 60 products", () => {
    expect(FAKE_STORES.map((s) => s.locationId)).toEqual(["00000001", "00000002", "00000003"]);
    for (const store of FAKE_STORES) expect(store.address.addressLine1).toMatch(/Example St$/);
    expect(FAKE_PRODUCTS.length).toBeGreaterThanOrEqual(55);
    const upcs = FAKE_PRODUCTS.map((p) => p.upc);
    expect(new Set(upcs).size).toBe(upcs.length);
    for (const upc of upcs) expect(upc).toMatch(/^\d{13}$/);
    for (const product of FAKE_PRODUCTS) {
      for (const category of product.categories) expect(category).toMatch(/^Example /);
    }
  });

  it("returns records that fit the shared contract", async () => {
    const client = fake();
    for (const store of await client.findStores({ zip: "00002" })) krogerStoreSchema.parse(store);
    for (const store of FAKE_STORES) {
      for (const term of ["chicken thighs", "onions", "spaghetti", "salmon", "ground beef"]) {
        for (const product of await client.searchProducts({ term, locationId: store.locationId })) {
          krogerProductSchema.parse(product);
        }
      }
    }
  });
});

describe("fake Kroger client: stores", () => {
  it("finds the stores near ZIPs 00001–00003, nearest first, and none elsewhere", async () => {
    const client = fake();
    expect((await client.findStores({ zip: "00003" })).map((s) => s.locationId)).toEqual([
      "00000003",
      "00000002",
      "00000001",
    ]);
    expect(await client.findStores({ zip: "90000" })).toEqual([]);
    expect((await client.findStores({ zip: "00001", limit: 1 })).map((s) => s.locationId)).toEqual(["00000001"]);
    await expect(client.findStores({ zip: "1" })).rejects.toMatchObject({ kind: "badRequest" });
  });

  it("has one store with no time zone, and one without pickup", async () => {
    const client = fake();
    expect((await client.findStores({ zip: "00001" })).map((s) => s.pickup)).toEqual([true, false, true]);
    expect((await client.getStore("00000001"))?.timezone).toBe("America/New_York");
    expect((await client.getStore("00000002"))?.timezone).toBe("America/Los_Angeles");
    expect((await client.getStore("00000003"))?.timezone).toBeNull();
    expect(await client.getStore("00000009")).toBeNull();
  });
});

describe("fake Kroger client: products", () => {
  it("matches every word of the term, plurals folded, in catalog order, near misses included", async () => {
    const results = await fake().searchProducts({ term: "chicken thighs", locationId: "00000001" });
    expect(results.map((p) => p.description)).toEqual([
      "Kroger® Boneless Skinless Chicken Thighs",
      "Simple Truth Organic® Boneless Skinless Chicken Thighs",
      "Meadowbrook Bone-In Chicken Thighs",
      "Valuemax Chicken Thighs Family Pack",
      "Spice Trail Chicken Thigh Seasoning",
    ]);
    expect(searchWords("Kroger® Roma Tomatoes, 80% Lean")).toEqual(["kroger", "roma", "tomato", "80", "lean"]);
  });

  it("gives no prices at a store it doesn't know, as Kroger gives none without a store", async () => {
    const results = await fake().searchProducts({ term: "onions", locationId: "00000009" });
    expect(results.length).toBeGreaterThan(0);
    for (const product of results) expect(product.price).toBeNull();
  });

  it("refuses what Kroger refuses", async () => {
    const client = fake();
    await expect(client.searchProducts({ term: "ab", locationId: "00000001" })).rejects.toMatchObject({
      kind: "badRequest",
    });
    await expect(client.searchProducts({ term: "onions", locationId: "x" })).rejects.toMatchObject({
      kind: "badRequest",
    });
    for (const id of ["..", "", "12a"]) {
      await expect(client.getProduct(id, "00000001")).rejects.toMatchObject({ kind: "badRequest" });
    }
  });

  it("treats a limit that isn't a number as the default", async () => {
    const client = fake();
    expect(await client.findStores({ zip: "00002", limit: Number.NaN })).toHaveLength(3);
    const all = await client.searchProducts({ term: "chicken", locationId: "00000001" });
    expect(await client.searchProducts({ term: "chicken", locationId: "00000001", limit: Number.NaN })).toEqual(all);
  });

  it("sets promo windows from its clock, ending at 23:59:59.999 store-local", async () => {
    const [thighs] = await fake().searchProducts({ term: "chicken thighs", locationId: "00000001" });
    expect(thighs.price).toEqual({
      regular: 5.99,
      promo: 3.99,
      effectiveAt: "2026-11-30T05:00:00.000Z", // Nov 30, 00:00 in New York
      expiresAt: "2026-12-07T04:59:59.999Z", // Dec 6, 23:59:59.999 in New York
    });

    const later = new Date(NOW.getTime() + 7 * 24 * 60 * 60 * 1000);
    const [moved] = await fake(later).searchProducts({ term: "chicken thighs", locationId: "00000001" });
    expect(moved.price?.expiresAt).toBe("2026-12-14T04:59:59.999Z");
  });

  it("covers expired, ending-today, far-future and regular prices", async () => {
    const client = fake();
    const beef = await client.searchProducts({ term: "ground beef", locationId: "00000001" });
    const byBrand = (brand: string) => beef.find((p) => p.brand === brand)!.price!;
    expect(byBrand("Kroger").expiresAt).toBe("2026-12-03T04:59:59.999Z"); // tonight, 23:59:59.999 in New York
    expect(Date.parse(byBrand("Prairie Ranch").expiresAt!)).toBeLessThan(NOW.getTime());
    expect(byBrand("Simple Truth Organic")).toEqual({
      regular: 7.99,
      promo: null,
      effectiveAt: "2026-11-02T05:00:00.000Z", // 30 days back, 00:00 in New York
      expiresAt: "9999-12-31T00:00:00.000Z",
    });
    for (const product of beef) expect(Date.parse(product.price!.effectiveAt!)).toBeLessThan(NOW.getTime());
    const [salmon] = await client.searchProducts({ term: "salmon fillet", locationId: "00000001" });
    expect(salmon.price?.expiresAt).toBe("2099-12-11T04:59:59.999Z");
  });

  it("has different promos at the second store", async () => {
    const client = fake();
    const at = async (locationId: string) =>
      (await client.searchProducts({ term: "chicken thighs", locationId })).map((p) => p.price?.promo ?? null);
    expect(await at("00000001")).toEqual([3.99, null, 1.99, 4.49, 2.49]);
    expect(await at("00000002")).toEqual([null, 6.99, 1.99, 4.49, 2.49]);
  });

  it("uses each store's own time zone for its day, and UTC for the store without one", () => {
    const ms = NOW.getTime();
    expect(storeDayBoundary(ms, 0, "America/Los_Angeles", "end")).toBe("2026-12-03T07:59:59.999Z");
    expect(storeDayBoundary(ms, 0, null, "start")).toBe("2026-12-02T00:00:00.000Z");
    // Across the March DST change in New York: 23:59:59.999 EDT.
    expect(storeDayBoundary(Date.parse("2027-03-13T15:00:00Z"), 1, "America/New_York", "end")).toBe(
      "2027-03-15T03:59:59.999Z",
    );
  });

  it("looks up a product by UPC", async () => {
    const product = await fake().getProduct("0000000000001", "00000001");
    expect(product?.description).toBe("Kroger® Boneless Skinless Chicken Thighs");
    expect(await fake().getProduct("9999999999999", "00000001")).toBeNull();
  });
});

describe("fake Kroger client: test controls", () => {
  it("fails the next call when asked, once, and logs every call", async () => {
    const client = fake();
    client.failNext({ kind: "rateLimited", retryAfterMs: 1000 });
    await expect(client.getStore("00000001")).rejects.toMatchObject({ kind: "rateLimited", retryAfterMs: 1000 });
    expect(await client.getStore("00000001")).not.toBeNull();
    expect(client.calls).toEqual([
      { method: "getStore", locationId: "00000001" },
      { method: "getStore", locationId: "00000001" },
    ]);
  });

  it("holds answers back by its delay, and lets the caller abort", async () => {
    const client = new FakeKrogerClient({ delayMs: 30 });
    const started = performance.now();
    await client.getStore("00000001");
    expect(performance.now() - started).toBeGreaterThanOrEqual(25);
    const controller = new AbortController();
    const pending = client.getStore("00000001", controller.signal);
    controller.abort(new Error("left"));
    await expect(pending).rejects.toThrow("left");
  });

  it("skips the delay for a signal that has already aborted", async () => {
    const client = new FakeKrogerClient({ delayMs: 10_000 });
    const controller = new AbortController();
    controller.abort(new Error("gone"));
    const started = performance.now();
    await expect(client.getStore("00000001", controller.signal)).rejects.toThrow("gone");
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("leaves no abort listener behind once the delay has passed", async () => {
    const client = new FakeKrogerClient({ delayMs: 1 });
    const signal = new AbortController().signal;
    const added: unknown[] = [];
    const removed: unknown[] = [];
    const add = signal.addEventListener.bind(signal);
    const remove = signal.removeEventListener.bind(signal);
    signal.addEventListener = ((type: string, listener: EventListener, options?: AddEventListenerOptions) => {
      added.push(listener);
      add(type, listener, options);
    }) as typeof signal.addEventListener;
    signal.removeEventListener = ((type: string, listener: EventListener) => {
      removed.push(listener);
      remove(type, listener);
    }) as typeof signal.removeEventListener;
    await client.getStore("00000001", signal);
    expect(added).toHaveLength(1);
    expect(removed).toEqual(added);
  });
});
