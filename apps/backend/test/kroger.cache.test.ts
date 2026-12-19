import { describe, expect, it } from "vitest";

import { withKrogerCache } from "../src/lib/adapters/kroger/cache";
import { FakeKrogerClient } from "../src/lib/adapters/kroger/fake";

const STORE = "00000001";

function setup(options: { maxEntries?: number; delayMs?: number } = {}) {
  let clock = 0;
  const fake = new FakeKrogerClient({ delayMs: options.delayMs });
  const cache = withKrogerCache(fake, {
    productTtlMs: 1000,
    storeTtlMs: 2000,
    maxEntries: options.maxEntries,
    now: () => clock,
  });
  const searches = () => fake.calls.filter((c) => c.method === "searchProducts").length;
  return {
    fake,
    cache,
    searches,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("Kroger cache", () => {
  it("serves a repeat search from memory, ignoring case and surrounding space", async () => {
    const { cache, searches } = setup();
    const first = await cache.searchProducts({ term: "onions", locationId: STORE });
    const again = await cache.searchProducts({ term: " Onions ", locationId: STORE });
    expect(again).toBe(first);
    expect(searches()).toBe(1);
  });

  it("keys by store and limit as well as term", async () => {
    const { cache, searches } = setup();
    await cache.searchProducts({ term: "onions", locationId: STORE });
    await cache.searchProducts({ term: "onions", locationId: "00000002" });
    await cache.searchProducts({ term: "onions", locationId: STORE, limit: 5 });
    expect(searches()).toBe(3);
  });

  it("expires entries after their lifetime", async () => {
    const { cache, searches, advance } = setup();
    await cache.searchProducts({ term: "onions", locationId: STORE });
    advance(999);
    await cache.searchProducts({ term: "onions", locationId: STORE });
    expect(searches()).toBe(1);
    advance(1);
    await cache.searchProducts({ term: "onions", locationId: STORE });
    expect(searches()).toBe(2);
  });

  it("answers a search with when its result was read from Kroger", async () => {
    const { cache, advance, searches } = setup({ delayMs: 5 });
    const onions = { term: "onions", locationId: STORE };

    advance(100);
    const first = await cache.searchProductsWithTime(onions);
    expect(first.readAt).toBe(100);
    advance(300);
    // A hit keeps the first read's time; case and spaces key the same entry.
    const again = await cache.searchProductsWithTime({ term: " Onions ", locationId: STORE });
    expect(again).toEqual({ products: first.products, readAt: 100 });
    expect(searches()).toBe(1);

    // Callers sharing one request get its time too.
    advance(1000);
    const shared = await Promise.all([cache.searchProductsWithTime(onions), cache.searchProductsWithTime(onions)]);
    expect(shared.map((result) => result.readAt)).toEqual([1400, 1400]);
    expect(searches()).toBe(2);
  });

  it("shares one request among concurrent misses for a key", async () => {
    const { cache, searches } = setup({ delayMs: 5 });
    const results = await Promise.all(
      Array.from({ length: 5 }, () => cache.searchProducts({ term: "onions", locationId: STORE })),
    );
    expect(searches()).toBe(1);
    expect(new Set(results).size).toBe(1);
  });

  it("lets a caller give up without cancelling the others' shared request", async () => {
    const { cache, searches } = setup({ delayMs: 10 });
    const controller = new AbortController();
    const quitter = cache.searchProducts({ term: "onions", locationId: STORE }, controller.signal);
    const stayer = cache.searchProducts({ term: "onions", locationId: STORE });
    controller.abort(new Error("gave up"));
    await expect(quitter).rejects.toThrow("gave up");
    expect((await stayer).length).toBeGreaterThan(0);
    expect(searches()).toBe(1);
  });

  it("refuses a caller that has already aborted, on a hit or a miss, without starting a request", async () => {
    const { cache, fake } = setup();
    await cache.getStore(STORE);
    const controller = new AbortController();
    controller.abort(new Error("gone"));
    await expect(cache.getStore(STORE, controller.signal)).rejects.toThrow("gone");
    await expect(cache.searchProducts({ term: "onions", locationId: STORE }, controller.signal)).rejects.toThrow(
      "gone",
    );
    expect(fake.calls).toHaveLength(1);
  });

  it("stops its shared requests when closed, and starts none after", async () => {
    const { cache, fake, searches } = setup({ delayMs: 1000 });
    const pending = cache.searchProducts({ term: "onions", locationId: STORE });
    cache.close();
    await expect(pending).rejects.toThrow("The Kroger cache is closed");
    await expect(cache.getStore(STORE)).rejects.toThrow("The Kroger cache is closed");
    expect(searches()).toBe(1);
    // The fake logs a call before it looks at the signal; the store lookup never got past it.
    expect(fake.calls.map((call) => call.method)).toEqual(["searchProducts", "getStore"]);
  });

  it("doesn't cache errors", async () => {
    const { fake, cache, searches } = setup();
    fake.failNext({ kind: "unavailable" });
    await expect(cache.searchProducts({ term: "onions", locationId: STORE })).rejects.toMatchObject({
      kind: "unavailable",
    });
    expect((await cache.searchProducts({ term: "onions", locationId: STORE })).length).toBeGreaterThan(0);
    expect(searches()).toBe(2);
  });

  it("drops the least recently used entry past the size cap", async () => {
    const { cache, searches } = setup({ maxEntries: 2 });
    await cache.searchProducts({ term: "onions", locationId: STORE });
    await cache.searchProducts({ term: "garlic", locationId: STORE });
    await cache.searchProducts({ term: "onions", locationId: STORE }); // now most recent
    await cache.searchProducts({ term: "lemon", locationId: STORE }); // pushes out garlic
    expect(cache.size).toBe(2);
    expect(searches()).toBe(3);
    await cache.searchProducts({ term: "onions", locationId: STORE });
    expect(searches()).toBe(3);
    await cache.searchProducts({ term: "garlic", locationId: STORE });
    expect(searches()).toBe(4);
  });

  it("caches stores, including unknown ones, and fills them from findStores", async () => {
    const { fake, cache } = setup();
    const stores = await cache.findStores({ zip: "00001" });
    expect(stores.length).toBe(3);
    expect(await cache.getStore(STORE)).toEqual(stores[0]);
    expect(await cache.getStore("00000009")).toBeNull();
    expect(await cache.getStore("00000009")).toBeNull();
    expect(fake.calls.map((c) => c.method)).toEqual(["findStores", "getStore"]);
  });

  it("caches getProduct by store and id for the product lifetime, including unknown products (Phase 7 T4)", async () => {
    const { fake, cache, advance } = setup();
    const lookups = () => fake.calls.filter((c) => c.method === "getProduct").length;
    const product = await cache.getProduct("0000000000001", STORE);
    expect(product?.upc).toBe("0000000000001");
    expect(await cache.getProduct("0000000000001", STORE)).toBe(product);
    expect(lookups()).toBe(1);
    // Another store, another entry; an unknown product is kept too.
    await cache.getProduct("0000000000001", "00000003");
    expect(await cache.getProduct("9999999999999", STORE)).toBeNull();
    expect(await cache.getProduct("9999999999999", STORE)).toBeNull();
    expect(lookups()).toBe(3);
    advance(1001);
    await cache.getProduct("0000000000001", STORE);
    expect(lookups()).toBe(4);
  });

  it("answers getProduct with when it was read from Kroger, a hit keeping the first read's time", async () => {
    const { cache, advance } = setup();
    advance(100);
    const first = await cache.getProductWithTime("0000000000001", STORE);
    expect(first).toMatchObject({ product: { upc: "0000000000001" }, readAt: 100 });
    advance(300);
    expect(await cache.getProductWithTime("0000000000001", STORE)).toEqual(first);
    expect(await cache.getProductWithTime("9999999999999", STORE)).toEqual({ product: null, readAt: 400 });
  });

  it("shares one getProduct between concurrent misses, and doesn't keep a failure", async () => {
    const { fake, cache } = setup({ delayMs: 5 });
    const lookups = () => fake.calls.filter((c) => c.method === "getProduct").length;
    const [first, second] = await Promise.all([
      cache.getProduct("0000000000002", STORE),
      cache.getProduct("0000000000002", STORE),
    ]);
    expect(first).toBe(second);
    expect(lookups()).toBe(1);
    fake.failNext({ kind: "unavailable" });
    await expect(cache.getProduct("0000000000003", STORE)).rejects.toMatchObject({ kind: "unavailable" });
    expect((await cache.getProduct("0000000000003", STORE))?.upc).toBe("0000000000003");
    expect(lookups()).toBe(3);
  });
});
