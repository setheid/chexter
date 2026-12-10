import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";

import type { FastifyInstance } from "fastify";
import { ObjectId } from "mongodb";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { KrogerProduct } from "@todo-app/shared/kroger";
import {
  EXPLORATION_ITEMS,
  EXPLORATION_TERMS_MAX,
  explorationSeed,
  selectExplorationTerms,
} from "@todo-app/shared/meal-ideas";

import { buildApp, type BuildAppOptions } from "../src/app";
import { getDb } from "../src/db/mongo";
import { seedMealPlanningData } from "../src/db/seed";
import { withKrogerCache } from "../src/lib/adapters/kroger/cache";
import { FAKE_STORE_WITH_OTHER_PROMOS, FAKE_STORES } from "../src/lib/adapters/kroger/fake-catalog";
import { FakeKrogerClient } from "../src/lib/adapters/kroger/fake";
import { SEARCH_CONCURRENCY } from "../src/modules/kroger/searches";
import { setKrogerLocationId } from "../src/modules/profile/service";
import {
  createUserSession,
  originHeaders,
  resetDb,
  startTestServer,
  stopTestServer,
  type TestUserSession,
} from "./helpers/server";

const NEW_YORK = FAKE_STORES.find((store) => store.timezone === "America/New_York")!;
const NO_ZONE = FAKE_STORES.find((store) => store.timezone === null)!;

/** The ten exploration items one test leaves unpinned: five on sale in the fake, five it doesn't carry. */
const OPEN_EXPLORATION = [
  "ground turkey",
  "salmon",
  "shrimp",
  "tofu",
  "zucchini",
  "artichoke",
  "asparagus",
  "beet",
  "bok choy",
  "cod",
];

/** Every other exploration item, as bulk lines: in a recipe, so not explored, but not recipe terms. */
const PINNED_EXPLORATION = EXPLORATION_ITEMS.filter((item) => !OPEN_EXPLORATION.includes(item)).map((item) => ({
  name: item,
  bulk: true,
}));

/** The fake's one ground turkey on sale, which a search for "turkey" finds too. */
const TURKEY_ON_SALE = "Meadowbrook 93% Lean Ground Turkey";

type SearchQuery = { term: string; locationId: string; limit?: number };

/** The fake, with searches a test can hold back until it releases them. A held search is logged once released. */
class HeldFake extends FakeKrogerClient {
  held = new Set<string>();
  /** Held searches started, released or not: a second search for a held term shows here. */
  started = 0;
  /** Every search's term, held or not, as it started. */
  begun: string[] = [];
  private releases: (() => void)[] = [];

  release(): void {
    for (const release of this.releases.splice(0)) release();
  }

  override async searchProducts(query: SearchQuery, signal?: AbortSignal) {
    this.begun.push(query.term);
    if (this.held.has(query.term)) {
      this.started++;
      await new Promise<void>((resolve) => this.releases.push(resolve));
      return super.searchProducts(query);
    }
    return super.searchProducts(query, signal);
  }
}

/** The fake, with products a test can take out of the catalog by description. */
class CatalogFake extends FakeKrogerClient {
  hidden = new Set<string>();

  override async searchProducts(query: SearchQuery, signal?: AbortSignal) {
    const products = await super.searchProducts(query, signal);
    return products.filter((product) => !this.hidden.has(product.description));
  }
}

/** The fake, saying when each search was read from Kroger, as the cache does: a term in `reads` is dated and edited. */
class DatedFake extends FakeKrogerClient {
  reads = new Map<string, { readAt: number; edit?: (products: KrogerProduct[]) => KrogerProduct[] }>();

  async searchProductsWithTime(query: SearchQuery, signal?: AbortSignal) {
    const products = await this.searchProducts(query, signal);
    const read = this.reads.get(query.term);
    return { products: read?.edit?.(products) ?? products, readAt: read?.readAt ?? 0 };
  }
}

/** The fake, with searches that never answer: each fails only once its signal aborts, as the real client's do. */
class HangingFake extends FakeKrogerClient {
  override searchProducts(query: SearchQuery, signal?: AbortSignal): Promise<KrogerProduct[]> {
    this.calls.push({ method: "searchProducts", term: query.term, locationId: query.locationId });
    return new Promise((_resolve, reject) => {
      signal?.addEventListener("abort", () => reject(signal.reason as Error), { once: true });
    });
  }
}

/** The fake, with a store lookup that never answers, whatever its signal. */
class StuckStoreFake extends FakeKrogerClient {
  override getStore(): Promise<null> {
    return new Promise(() => {});
  }
}

/** The fake, with searches that fail as a bug would, quoting the term in the error's message. */
class BuggyFake extends FakeKrogerClient {
  buggy = false;

  override async searchProducts(query: SearchQuery, signal?: AbortSignal) {
    if (this.buggy) throw new TypeError(`No search for ${query.term}`);
    return super.searchProducts(query, signal);
  }
}

/** A log stream a test reads back. No `base`: pino's hostname could hold any word a test looks for. */
function capturedLogger() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      lines.push(chunk.toString());
      callback();
    },
  });
  return { lines, logger: { level: "trace", stream, base: null } };
}

let app: FastifyInstance;
let fake: CatalogFake;
let alice: TestUserSession;
let bob: TestUserSession;
let ipCounter = 0;

beforeAll(async () => {
  fake = new CatalogFake();
  app = await startTestServer({ kroger: fake });
});

afterAll(async () => {
  await stopTestServer();
});

beforeEach(async () => {
  await resetDb();
  fake.calls.length = 0;
  fake.hidden.clear();
  alice = await createUserSession(app);
  bob = await createUserSession(app);
});

function as(user: TestUserSession, instance: FastifyInstance = app) {
  const { cookies } = user;
  const remoteAddress = `10.40.${Math.floor(++ipCounter / 250) % 250}.${(ipCounter % 250) + 1}`;
  return {
    get: (url: string) => instance.inject({ method: "GET", url, cookies, remoteAddress }),
    post: (url: string, payload: Record<string, unknown>) =>
      instance.inject({ method: "POST", url, headers: originHeaders, cookies, payload, remoteAddress }),
    patch: (url: string, payload: Record<string, unknown>) =>
      instance.inject({ method: "PATCH", url, headers: originHeaders, cookies, payload, remoteAddress }),
  };
}

type IngredientSpec = string | { name: string; bulk: boolean };

async function saveRecipe(
  user: TestUserSession,
  name: string,
  ingredients: IngredientSpec[],
  instance: FastifyInstance = app,
): Promise<void> {
  const response = await as(user, instance).post("/api/recipes", {
    name,
    servings: 2,
    instructions: [],
    ingredients: ingredients.map((ingredient) => {
      const { name: ingredientName, bulk } =
        typeof ingredient === "string" ? { name: ingredient, bulk: false } : ingredient;
      return { name: ingredientName, quantity: "1", storeQuantity: "1", bulk };
    }),
  });
  expect(response.statusCode, response.body).toBe(201);
}

function searched(client: FakeKrogerClient = fake): string[] {
  return client.calls.flatMap((call) => (call.method === "searchProducts" ? [call.term] : []));
}

function krogerCalls(client: FakeKrogerClient = fake) {
  return client.calls.length;
}

/** An app on the same database, for a test that needs other settings; closed by the test. */
async function otherApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const instance = buildApp(options);
  await instance.ready();
  return instance;
}

function saleItemsFor(user: TestUserSession, exploration = false, instance: FastifyInstance = app) {
  return instance.saleChecks.saleItemsFor(user.userId, { exploration });
}

describe("saleItemsFor", () => {
  describe("statuses", () => {
    it("off: with Kroger off on the server, searching nothing", async () => {
      const off = await otherApp({ kroger: null });
      try {
        const user = await createUserSession(off);
        await setKrogerLocationId(user.userId, NEW_YORK.locationId);
        expect(await saleItemsFor(user, true, off)).toEqual({
          status: "off",
          yours: [],
          exploration: [],
          termsChecked: 0,
          termsSkipped: 0,
        });
      } finally {
        await off.close();
      }
    });

    it("off: for a user who turned Kroger off, without asking Kroger, though a store is saved", async () => {
      await setKrogerLocationId(alice.userId, NEW_YORK.locationId);
      await saveRecipe(alice, "Thighs", ["chicken thighs"]);
      const optOut = await as(alice).patch("/api/profile", { krogerOptOut: true });
      expect(optOut.statusCode, optOut.body).toBe(200);

      expect(await saleItemsFor(alice, true)).toMatchObject({ status: "off", yours: [], exploration: [] });
      expect(krogerCalls()).toBe(0);
    });

    it("noStore: with no store chosen, without asking Kroger", async () => {
      await saveRecipe(alice, "Thighs", ["chicken thighs"]);
      expect(await saleItemsFor(alice, true)).toMatchObject({ status: "noStore", yours: [], exploration: [] });
      expect(krogerCalls()).toBe(0);
    });

    it("unlisted: when Kroger no longer lists the store, or lists it with no time zone", async () => {
      await saveRecipe(alice, "Thighs", ["chicken thighs"]);
      await setKrogerLocationId(alice.userId, "99999999");
      expect(await saleItemsFor(alice, true)).toMatchObject({ status: "unlisted", yours: [] });
      await setKrogerLocationId(alice.userId, NO_ZONE.locationId);
      expect(await saleItemsFor(alice, true)).toMatchObject({ status: "unlisted", yours: [] });
      expect(searched()).toEqual([]);
    });

    it("failed: when the store can't be looked up", async () => {
      await setKrogerLocationId(alice.userId, NEW_YORK.locationId);
      await saveRecipe(alice, "Thighs", ["chicken thighs"]);
      fake.failNext({ kind: "unavailable" });
      expect(await saleItemsFor(alice, true)).toMatchObject({ status: "failed", yours: [], exploration: [] });
      expect(searched()).toEqual([]);
    });

    it("failed: by the time limit when the store lookup never answers, without searching", async () => {
      const stuck = new StuckStoreFake();
      const limited = await otherApp({ kroger: stuck, recipeDeals: { timeLimitMs: 50 } });
      try {
        const user = await createUserSession(limited);
        await setKrogerLocationId(user.userId, NEW_YORK.locationId);
        await saveRecipe(user, "Thighs", ["chicken thighs"], limited);
        const startedAt = performance.now();
        expect(await saleItemsFor(user, true, limited)).toMatchObject({ status: "failed", yours: [], exploration: [] });
        expect(performance.now() - startedAt).toBeLessThan(2000);
        expect(searched(stuck)).toEqual([]);
      } finally {
        await limited.close();
      }
    });

    it("failed: when not one search finishes", async () => {
      await setKrogerLocationId(alice.userId, NEW_YORK.locationId);
      await saveRecipe(alice, "Thighs", ["chicken thighs"]);
      const getStore = fake.getStore.bind(fake);
      fake.getStore = async (locationId, signal) => {
        const store = await getStore(locationId, signal);
        fake.failNext({ kind: "unavailable" });
        return store;
      };
      try {
        expect(await saleItemsFor(alice)).toEqual({
          status: "failed",
          yours: [],
          exploration: [],
          termsChecked: 0,
          termsSkipped: 1,
        });
      } finally {
        fake.getStore = getStore;
      }
    });

    it("ok: the user's items on sale, best discount first, and nothing for a user with no recipes", async () => {
      await setKrogerLocationId(alice.userId, NEW_YORK.locationId);
      // Salmon is in two recipes, so it's searched first; at 18% off it's listed last.
      await saveRecipe(alice, "Salmon bake", ["salmon", "lemon"]);
      await saveRecipe(alice, "Salmon pasta", ["salmon", "spaghetti"]);
      await saveRecipe(alice, "Turkey chili", ["ground turkey", "kidney beans"]);

      const items = await saleItemsFor(alice);
      expect(items).toMatchObject({ status: "ok", exploration: [], termsSkipped: 0 });
      // Spaghetti 44% off, ground turkey 25%, salmon 18%; no lemon or kidney bean deal in the fake.
      expect(items.yours).toEqual(["spaghetti", "ground turkey", "salmon"]);
      expect(items.termsChecked).toBe(searched().length);

      await setKrogerLocationId(bob.userId, NEW_YORK.locationId);
      expect(await saleItemsFor(bob)).toEqual({
        status: "ok",
        yours: [],
        exploration: [],
        termsChecked: 0,
        termsSkipped: 0,
      });
    });

    it("lists a seeded user's on-sale items", async () => {
      await seedMealPlanningData(alice.userId);
      await setKrogerLocationId(alice.userId, NEW_YORK.locationId);
      const items = await saleItemsFor(alice, true);
      expect(items.status).toBe("ok");
      expect(items.yours).toEqual(expect.arrayContaining(["chicken thigh", "ground turkey", "onion"]));
    });
  });

  describe("what counts as on sale", () => {
    beforeEach(async () => {
      await setKrogerLocationId(alice.userId, NEW_YORK.locationId);
    });

    it("under 'pasta: always gluten-free', lists a gluten-free pasta's sale and not a plain one's", async () => {
      // Plain and gluten-free spaghetti are both on sale.
      await saveRecipe(alice, "Spaghetti night", ["spaghetti"]);
      const rule = await as(alice).patch("/api/profile", {
        productTypeRules: [{ productTypeKey: "pasta", require: ["glutenFree"] }],
      });
      expect(rule.statusCode, rule.body).toBe(200);
      expect((await saleItemsFor(alice)).yours).toEqual(["spaghetti"]);

      // With only the plain one on sale, spaghetti isn't on the list.
      fake.hidden.add("Pasta Nonna Gluten Free Spaghetti");
      expect(await saleItemsFor(alice)).toMatchObject({ status: "ok", yours: [], termsChecked: 1 });

      // And without the rule, the plain one's sale counts.
      const cleared = await as(alice).patch("/api/profile", { productTypeRules: [] });
      expect(cleared.statusCode, cleared.body).toBe(200);
      expect((await saleItemsFor(alice)).yours).toEqual(["spaghetti"]);
    });

    it("leaves out an item whose only sale is out of stock", async () => {
      await saveRecipe(alice, "Salmon bake", ["salmon"]);
      expect((await saleItemsFor(alice)).yours).toEqual(["salmon"]);

      // At this store the fresh fillet has no promo, and the frozen one on sale is out of stock.
      await setKrogerLocationId(alice.userId, FAKE_STORE_WITH_OTHER_PROMOS);
      expect(await saleItemsFor(alice)).toMatchObject({ status: "ok", yours: [], termsChecked: 1 });
    });

    it("leaves out cheese, eggs and bulk lines, which aren't main ingredients", async () => {
      await saveRecipe(alice, "Frittata", ["cheddar cheese", "eggs", { name: "onion", bulk: true }]);
      expect(await saleItemsFor(alice)).toMatchObject({ status: "ok", yours: [], termsChecked: 0 });
      expect(searched()).toEqual([]);
    });
  });

  describe("exploration", () => {
    beforeEach(async () => {
      await setKrogerLocationId(alice.userId, NEW_YORK.locationId);
    });

    it("searches the week's exploration items and lists their sales apart from the user's", async () => {
      // Every exploration item but ten is in a recipe (as a bulk line, so it isn't a recipe term): those ten are left.
      await saveRecipe(alice, "Everything", ["chicken thighs", ...PINNED_EXPLORATION]);

      const items = await saleItemsFor(alice, true);
      expect(items.status).toBe("ok");
      expect(items.yours).toEqual(["chicken thigh"]);
      // Zucchini 34% off, ground turkey 25%, tofu and shrimp 20%, salmon 18%.
      expect(items.exploration).toEqual(["zucchini", "ground turkey", "tofu", "shrimp", "salmon"]);
      expect(searched().sort()).toEqual(["chicken thigh", ...OPEN_EXPLORATION].sort());
      expect(items).toMatchObject({ termsChecked: 11, termsSkipped: 0 });
    });

    it("searches at most EXPLORATION_TERMS_MAX, the same ones all week and others the next", async () => {
      // A Wednesday, the Friday after it, and the next Wednesday (UTC).
      let clock = new Date("2026-12-09T12:00:00Z");
      const clockedFake = new FakeKrogerClient();
      const clocked = await otherApp({ kroger: clockedFake, recipeDeals: { now: () => clock } });
      try {
        const user = await createUserSession(clocked);
        await setKrogerLocationId(user.userId, NEW_YORK.locationId);
        const searchedFor = async () => {
          clockedFake.calls.length = 0;
          const items = await saleItemsFor(user, true, clocked);
          expect(items).toMatchObject({ status: "ok", yours: [] });
          return searched(clockedFake).sort();
        };
        const expected = selectExplorationTerms({
          recipes: [],
          purchaseItems: [],
          settings: [],
          seed: explorationSeed(user.userId.toHexString(), clock),
          now: clock,
        });
        expect(expected).toHaveLength(EXPLORATION_TERMS_MAX);

        const wednesday = await searchedFor();
        expect(wednesday).toEqual([...expected].sort());
        clock = new Date("2026-12-11T12:00:00Z");
        expect(await searchedFor()).toEqual(wednesday);
        clock = new Date("2026-12-16T12:00:00Z");
        const nextWeek = await searchedFor();
        expect(nextWeek).toHaveLength(EXPLORATION_TERMS_MAX);
        expect(nextWeek).not.toEqual(wednesday);
      } finally {
        await clocked.close();
      }
    });

    it("leaves out an item the user bought lately", async () => {
      await saveRecipe(alice, "Everything", PINNED_EXPLORATION);
      const bought = await as(alice).post("/api/purchases/bulk", {
        requestId: randomUUID(),
        entries: [{ name: "zucchini" }],
      });
      expect(bought.statusCode, bought.body).toBe(201);

      const items = await saleItemsFor(alice, true);
      expect(searched()).not.toContain("zucchini");
      expect(items.exploration).toEqual(["ground turkey", "tofu", "shrimp", "salmon"]);
    });

    it("leaves out an item the user buys at another store", async () => {
      await saveRecipe(alice, "Everything", PINNED_EXPLORATION);
      const elsewhere = await as(alice).patch("/api/items", { itemKey: "zucchini", store: "Costco" });
      expect(elsewhere.statusCode, elsewhere.body).toBe(200);

      const items = await saleItemsFor(alice, true);
      expect(searched()).not.toContain("zucchini");
      expect(items.exploration).toEqual(["ground turkey", "tofu", "shrimp", "salmon"]);
    });

    it("isn't searched unless asked for", async () => {
      expect(await saleItemsFor(alice)).toMatchObject({ status: "ok", exploration: [], termsChecked: 0 });
      expect(searched()).toEqual([]);
    });
  });

  describe("shared with Meal planning's marks", () => {
    it("searches each term once for a recipe-deals request followed by a sale check, through the cache", async () => {
      const inner = new FakeKrogerClient();
      const cached = await otherApp({ kroger: withKrogerCache(inner) });
      try {
        const user = await createUserSession(cached);
        await setKrogerLocationId(user.userId, NEW_YORK.locationId);
        await saveRecipe(user, "Thighs and onions", ["chicken thighs", "onion"], cached);

        const deals = await as(user, cached).get("/api/recipe-deals");
        expect(deals.statusCode, deals.body).toBe(200);
        expect(searched(inner).sort()).toEqual(["chicken thigh", "onion"]);

        const items = await saleItemsFor(user, false, cached);
        expect(items.yours.sort()).toEqual(["chicken thigh", "onion"]);
        expect(searched(inner)).toHaveLength(2);
      } finally {
        await cached.close();
      }
    });

    it("joins the route's run while its searches are in flight, rather than searching again", async () => {
      const held = new HeldFake();
      const limited = await otherApp({ kroger: held, recipeDeals: { timeLimitMs: 50 } });
      try {
        const user = await createUserSession(limited);
        await setKrogerLocationId(user.userId, NEW_YORK.locationId);
        await saveRecipe(user, "Thighs and onions", ["chicken thighs", "onion"], limited);
        held.held.add("onion");

        const deals = await as(user, limited).get("/api/recipe-deals");
        expect(deals.json()).toMatchObject({ partial: true, termsChecked: 1 });
        expect(searched(held)).toEqual(["chicken thigh"]);
        expect(held.started).toBe(1);

        // The onion search is still going: the sale check takes the run's answer and searches nothing.
        expect(await saleItemsFor(user, false, limited)).toMatchObject({
          status: "ok",
          yours: ["chicken thigh"],
          termsChecked: 1,
          termsSkipped: 1,
        });
        expect(searched(held)).toEqual(["chicken thigh"]);
        expect(held.started).toBe(1);
      } finally {
        held.release();
        await limited.close();
      }
    });

    it("keeps one user's run from another's at the same store", async () => {
      await setKrogerLocationId(alice.userId, NEW_YORK.locationId);
      await setKrogerLocationId(bob.userId, NEW_YORK.locationId);
      await saveRecipe(alice, "Thighs", ["chicken thighs"]);
      await saveRecipe(bob, "Turkey chili", ["ground turkey"]);

      const [forAlice, forBob] = await Promise.all([saleItemsFor(alice), saleItemsFor(bob)]);
      expect(forAlice.yours).toEqual(["chicken thigh"]);
      expect(forBob.yours).toEqual(["ground turkey"]);
    });
  });

  describe("two runs", () => {
    let dated: DatedFake;
    let datedApp: FastifyInstance;
    let user: TestUserSession;

    beforeEach(async () => {
      dated = new DatedFake();
      datedApp = await otherApp({ kroger: dated });
      user = await createUserSession(datedApp);
      await setKrogerLocationId(user.userId, NEW_YORK.locationId);
      // "turkey" is the one recipe term, and ground turkey one of the ten exploration items: both find the same products.
      await saveRecipe(user, "Everything", ["turkey", ...PINNED_EXPLORATION], datedApp);
    });

    afterEach(async () => {
      await datedApp.close();
    });

    it("takes a product both runs found as the newer read has it, so an older one can't bring back a gone sale", async () => {
      // Read just now for "turkey", with the sale over; read earlier for "ground turkey", still on sale.
      const saleOver = (products: KrogerProduct[]) =>
        products.map((product) => ({ ...product, price: product.price && { ...product.price, promo: null } }));
      dated.reads.set("turkey", { readAt: 2000, edit: saleOver });
      dated.reads.set("ground turkey", { readAt: 1000 });

      const items = await saleItemsFor(user, true, datedApp);
      expect(items).toMatchObject({ status: "ok", yours: [], termsChecked: 11 });
      expect(items.exploration).toEqual(["zucchini", "tofu", "shrimp", "salmon"]);
    });

    it("lists a recipe item by its own search's products only, as Meal planning marks it", async () => {
      // The "turkey" search doesn't find the ground turkey on sale; the "ground turkey" search does.
      dated.reads.set("turkey", {
        readAt: 0,
        edit: (products) => products.filter((product) => product.description !== TURKEY_ON_SALE),
      });

      const items = await saleItemsFor(user, true, datedApp);
      expect(items).toMatchObject({ status: "ok", yours: [] });
      expect(items.exploration).toEqual(["zucchini", "ground turkey", "tofu", "shrimp", "salmon"]);

      const deals = await as(user, datedApp).get("/api/recipe-deals");
      expect(deals.statusCode, deals.body).toBe(200);
      expect(deals.json()).toMatchObject({ recipes: [], deals: {} });
    });
  });

  it("starts the exploration searches once the recipe run has started its last, so Meal planning's go first", async () => {
    const held = new HeldFake();
    const limited = await otherApp({ kroger: held, recipeDeals: { timeLimitMs: 50 } });
    try {
      const user = await createUserSession(limited);
      await setKrogerLocationId(user.userId, NEW_YORK.locationId);
      // One more recipe term than a run keeps in flight, each held until released.
      const recipeTerms = ["chicken thigh", "lemon", "onion", "salmon", "spaghetti"];
      await saveRecipe(user, "Five", ["chicken thighs", "lemon", "onion", "salmon", "spaghetti"], limited);
      for (const term of recipeTerms) held.held.add(term);

      // By the time limit, four recipe searches have started, and not one exploration search.
      expect(await saleItemsFor(user, true, limited)).toMatchObject({
        status: "failed",
        termsChecked: 0,
        termsSkipped: recipeTerms.length + EXPLORATION_TERMS_MAX,
      });
      expect(held.begun).toHaveLength(SEARCH_CONCURRENCY);

      // Once one is done, the fifth starts, and only then the exploration searches, which carry on after the answer.
      held.release();
      await vi.waitFor(() => expect(held.begun).toHaveLength(recipeTerms.length + EXPLORATION_TERMS_MAX));
      expect(held.begun.slice(0, recipeTerms.length).sort()).toEqual(recipeTerms);
    } finally {
      held.release();
      await limited.close();
    }
  });

  describe("closing", () => {
    it("stops its runs before the cache closes: no search fails, and none starts after", async () => {
      const { lines, logger } = capturedLogger();
      const hanging = new HangingFake();
      const closing = buildApp({ kroger: withKrogerCache(hanging), logger });
      // Another hook that takes a moment to close, as a later task's may: the runs must stop first all the same.
      closing.addHook("onClose", async () => {
        await new Promise((resolve) => setImmediate(resolve));
      });
      await closing.ready();
      const terms = ["chicken thigh", "lemon", "onion", "salmon", "spaghetti"];
      const run = closing.saleChecks.searches(new ObjectId(), NEW_YORK.locationId, terms);
      expect(searched(hanging)).toHaveLength(SEARCH_CONCURRENCY);

      await closing.close();
      await run.done;
      expect(searched(hanging)).toHaveLength(SEARCH_CONCURRENCY);
      expect(await run.answer(0)).toMatchObject({ termsChecked: 0, termsSkipped: terms.length });
      expect(lines.join("\n")).not.toContain("search failed");
    });

    it("starts no search once closed, and answers failed", async () => {
      const afterClose = new FakeKrogerClient();
      const closing = await otherApp({ kroger: afterClose });
      const user = await createUserSession(closing);
      await setKrogerLocationId(user.userId, NEW_YORK.locationId);
      await saveRecipe(user, "Thighs", ["chicken thighs"], closing);
      await closing.close();
      afterClose.calls.length = 0;

      expect(await saleItemsFor(user, true, closing)).toEqual({
        status: "failed",
        yours: [],
        exploration: [],
        termsChecked: 0,
        termsSkipped: 0,
      });
      const run = closing.saleChecks.searches(user.userId, NEW_YORK.locationId, ["onion"]);
      await run.done;
      expect(await run.answer(0)).toMatchObject({ termsChecked: 0, termsSkipped: 1 });
      expect(krogerCalls(afterClose)).toBe(0);
    });
  });

  describe("nothing kept", () => {
    it("writes nothing to Mongo but the usage counter", async () => {
      await setKrogerLocationId(alice.userId, NEW_YORK.locationId);
      await saveRecipe(alice, "Thighs and onions", ["chicken thighs", "onion"]);
      const snapshot = async () => {
        const db = getDb();
        const collections = (await db.listCollections({}, { nameOnly: true }).toArray())
          .map((collection) => collection.name)
          .filter((name) => name !== "krogerUsage")
          .sort();
        const documents = await Promise.all(
          collections.map(async (name) => [name, await db.collection(name).find().toArray()] as const),
        );
        return { collections, documents: JSON.stringify(documents) };
      };

      const before = await snapshot();
      expect((await saleItemsFor(alice, true)).yours.length).toBeGreaterThan(0);
      expect(await snapshot()).toEqual(before);
    });

    it("logs counts and which run failed, never a term, an item or the store id", async () => {
      const { lines, logger } = capturedLogger();
      const logFake = new BuggyFake();
      const logged = await otherApp({ kroger: logFake, logger });
      try {
        const user = await createUserSession(logged);
        await setKrogerLocationId(user.userId, NEW_YORK.locationId);
        await saveRecipe(user, "Thighs and onions", ["chicken thighs", "onion"], logged);
        lines.length = 0;

        expect((await saleItemsFor(user, true, logged)).yours.length).toBe(2);
        logFake.failNext({ kind: "badRequest" });
        expect((await saleItemsFor(user, true, logged)).status).toBe("failed");
        // A bug in every search: each run's failures say which run they're from, and not the error's message.
        logFake.buggy = true;
        expect((await saleItemsFor(user, true, logged)).status).toBe("failed");

        const output = lines.join("\n");
        expect(output).toContain("Sale items checked");
        expect(output).toContain('"saleStatus":"ok"');
        expect(output).toContain('"krogerError":"badRequest"');
        const parsed = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
        expect(parsed.filter((line) => line.msg === "Kroger sale search failed")).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ saleRun: "recipes", errName: "TypeError" }),
            expect.objectContaining({ saleRun: "exploration", errName: "TypeError" }),
          ]),
        );
        for (const secret of ["chicken", "onion", "Thighs", ...EXPLORATION_ITEMS]) {
          expect(output).not.toContain(secret);
        }
        expect(output).not.toMatch(new RegExp(`(?<![\\d.])${NEW_YORK.locationId}(?!\\d)`));
      } finally {
        await logged.close();
      }
    });
  });
});
