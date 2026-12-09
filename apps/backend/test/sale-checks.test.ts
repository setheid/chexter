import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";

import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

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

/** The fake, with searches a test can hold back until it releases them. A held search is logged once released. */
class HeldFake extends FakeKrogerClient {
  held = new Set<string>();
  /** Held searches started, released or not: a second search for a held term shows here. */
  started = 0;
  private releases: (() => void)[] = [];

  release(): void {
    for (const release of this.releases.splice(0)) release();
  }

  override async searchProducts(query: { term: string; locationId: string; limit?: number }, signal?: AbortSignal) {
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

  override async searchProducts(query: { term: string; locationId: string; limit?: number }, signal?: AbortSignal) {
    const products = await super.searchProducts(query, signal);
    return products.filter((product) => !this.hidden.has(product.description));
  }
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
      const pinned = EXPLORATION_ITEMS.filter((item) => !OPEN_EXPLORATION.includes(item));
      await saveRecipe(alice, "Everything", ["chicken thighs", ...pinned.map((item) => ({ name: item, bulk: true }))]);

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
      const pinned = EXPLORATION_ITEMS.filter((item) => !OPEN_EXPLORATION.includes(item));
      await saveRecipe(
        alice,
        "Everything",
        pinned.map((item) => ({ name: item, bulk: true })),
      );
      const bought = await as(alice).post("/api/purchases/bulk", {
        requestId: randomUUID(),
        entries: [{ name: "zucchini" }],
      });
      expect(bought.statusCode, bought.body).toBe(201);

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

    it("logs counts, never a term, an item or the store id", async () => {
      const lines: string[] = [];
      const stream = new Writable({
        write(chunk: Buffer, _encoding, callback) {
          lines.push(chunk.toString());
          callback();
        },
      });
      const logFake = new FakeKrogerClient();
      const logged = await otherApp({ kroger: logFake, logger: { level: "trace", stream } });
      try {
        const user = await createUserSession(logged);
        await setKrogerLocationId(user.userId, NEW_YORK.locationId);
        await saveRecipe(user, "Thighs and onions", ["chicken thighs", "onion"], logged);
        lines.length = 0;

        expect((await saleItemsFor(user, true, logged)).yours.length).toBe(2);
        logFake.failNext({ kind: "badRequest" });
        expect((await saleItemsFor(user, true, logged)).status).toBe("failed");

        const output = lines.join("\n");
        expect(output).toContain("Sale items checked");
        expect(output).toContain('"saleStatus":"ok"');
        expect(output).toContain('"krogerError":"badRequest"');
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
