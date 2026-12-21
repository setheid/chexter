import { describe, expect, it } from "vitest";

import type { KrogerProduct } from "@todo-app/shared/kroger";

import { type KrogerClient, KrogerError } from "../src/lib/adapters/kroger";
import { FAKE_STORES } from "../src/lib/adapters/kroger/fake-catalog";
import { FakeKrogerClient } from "../src/lib/adapters/kroger/fake";
import { runSearches, SEARCH_CONCURRENCY, type RunSearchesOptions } from "../src/modules/kroger/searches";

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

function start(kroger: KrogerClient, terms: string[], options: Partial<RunSearchesOptions> = {}) {
  return runSearches({
    kroger,
    locationId: STORE,
    terms,
    now: () => 0,
    signal: new AbortController().signal,
    log: quiet,
    ...options,
  });
}

function run(kroger: KrogerClient, terms: string[]) {
  return start(kroger, terms).answer(1000);
}

/** A client whose searches find nothing, each answered only when the test says, and the terms in the order they started. */
function waiting() {
  const started: string[] = [];
  const pending: (() => void)[] = [];
  const kroger = stub(
    ({ term }) =>
      new Promise((resolve) => {
        started.push(term);
        pending.push(() => resolve({ products: [], readAt: 0 }));
      }),
  );
  const answerAll = () => {
    for (const answer of pending.splice(0)) answer();
  };
  return { kroger, started, pending, answerAll };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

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
    expect(answer.readAt).toEqual(new Map([[onion.productId, 200]]));
    expect(answer).toMatchObject({ termsChecked: 2, oldestReadAt: 100 });
    // Each term's own finds, by id, for a cart line that takes only its own (Phase 7 T4).
    expect(answer.foundByTerm).toEqual(
      new Map([
        ["onion", [onion.productId]],
        ["red onion", [onion.productId]],
      ]),
    );
  });

  it("leaves a term that failed, or hasn't finished, out of foundByTerm", async () => {
    const kroger = stub(async ({ term }) => {
      if (term === "garlic") throw new KrogerError("unavailable");
      if (term === "lemon") await new Promise(() => {});
      return { products: [], readAt: 0 };
    });
    const answer = await start(kroger, ["onion", "garlic", "lemon"]).answer(20);
    expect([...answer.foundByTerm.keys()]).toEqual(["onion"]);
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

  it("settles allStarted once its last search has started, before that search is done", async () => {
    const { kroger, started, pending, answerAll } = waiting();
    const terms = Array.from({ length: SEARCH_CONCURRENCY + 1 }, (_, index) => `term ${index}`);
    const handle = start(kroger, terms);
    let allStarted = false;
    void handle.allStarted.then(() => {
      allStarted = true;
    });

    await tick();
    expect(started).toHaveLength(SEARCH_CONCURRENCY);
    expect(allStarted).toBe(false);

    pending.shift()?.();
    await tick();
    expect(started).toEqual(terms);
    expect(allStarted).toBe(true);

    answerAll();
    await handle.done;
  });

  it("waits its turn behind `after`, answering meanwhile with nothing found", async () => {
    const { kroger, started, answerAll } = waiting();
    let open = () => {};
    const after = new Promise<void>((resolve) => {
      open = resolve;
    });
    const handle = start(kroger, ["onion", "garlic"], { after });

    expect(await handle.answer(10)).toMatchObject({ termsChecked: 0, termsSkipped: 2, everyTermFailedWith: null });
    expect(started).toEqual([]);

    open();
    await tick();
    expect(started).toEqual(["onion", "garlic"]);
    answerAll();
    expect(await handle.answer(1000)).toMatchObject({ termsChecked: 2, termsSkipped: 0 });
  });

  it("stops waiting its turn when stopped, and starts nothing", async () => {
    const { kroger, started } = waiting();
    const stopper = new AbortController();
    const handle = start(kroger, ["onion"], { signal: stopper.signal, after: new Promise<void>(() => {}) });

    stopper.abort();
    await handle.done;
    await handle.allStarted;
    expect(started).toEqual([]);
  });
});
