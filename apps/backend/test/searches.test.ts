import { describe, expect, it } from "vitest";

import type { KrogerProduct } from "@todo-app/shared/kroger";

import { type KrogerClient, KrogerError } from "../src/lib/adapters/kroger";
import { FAKE_STORES } from "../src/lib/adapters/kroger/fake-catalog";
import { FakeKrogerClient } from "../src/lib/adapters/kroger/fake";
import { runSearches } from "../src/modules/kroger/searches";

const STORE = FAKE_STORES[0].locationId;
const quiet = { info: () => {}, warn: () => {} };

/** A client whose searches only `search` answers. */
function stub(search: NonNullable<KrogerClient["searchProductsWithTime"]>): KrogerClient {
  const unused = () => Promise.reject(new Error("not used"));
  return {
    findStores: unused,
    getStore: unused,
    getProduct: unused,
    searchProducts: (query, signal) => search(query, signal).then(({ products }) => products),
    searchProductsWithTime: search,
  };
}

function run(kroger: KrogerClient, terms: string[]) {
  return runSearches({
    kroger,
    locationId: STORE,
    terms,
    now: () => 0,
    signal: new AbortController().signal,
    log: quiet,
  }).answer(1000);
}

describe("runSearches", () => {
  it("lists a product two terms found once, as the newer read has it", async () => {
    const [onion] = await new FakeKrogerClient().searchProducts({ term: "onion", locationId: STORE });
    const older: KrogerProduct = { ...onion, description: "As read an hour ago" };
    const newer: KrogerProduct = { ...onion, description: "As read just now" };
    const kroger = stub(({ term }) =>
      Promise.resolve(term === "red onion" ? { products: [older], readAt: 100 } : { products: [newer], readAt: 200 }),
    );

    // The older read's term comes last, where a plain "last one wins" would keep it.
    const answer = await run(kroger, ["onion", "red onion"]);
    expect(answer.products).toEqual([newer]);
    expect(answer).toMatchObject({ termsChecked: 2, oldestReadAt: 100 });
  });

  it("reports unavailable when every term failed and any of them met it, whichever failed last", async () => {
    const kroger = stub(async ({ term }) => {
      if (term === "onion") throw new KrogerError("unavailable");
      await new Promise((resolve) => setImmediate(resolve));
      throw new KrogerError("badRequest");
    });
    expect(await run(kroger, ["onion", "garlic"])).toMatchObject({
      termsChecked: 0,
      everyTermFailedWith: "unavailable",
    });

    const refused = stub(() => Promise.reject(new KrogerError("badRequest")));
    expect(await run(refused, ["onion", "garlic"])).toMatchObject({ everyTermFailedWith: "badRequest" });
  });
});
