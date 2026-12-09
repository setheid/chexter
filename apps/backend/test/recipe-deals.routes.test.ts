import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";

import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { Recipe } from "@todo-app/shared";
import type { RecipeDealsResponse } from "@todo-app/shared/recipe-deals";

import { buildApp, type BuildAppOptions } from "../src/app";
import { getDb } from "../src/db/mongo";
import { KrogerError } from "../src/lib/adapters/kroger";
import { withKrogerCache } from "../src/lib/adapters/kroger/cache";
import { FAKE_PRODUCTS, FAKE_STORES } from "../src/lib/adapters/kroger/fake-catalog";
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

/** The fake catalog's UPC for a description, so tests name products as a person would. */
function upcOf(description: string): string {
  return FAKE_PRODUCTS.find((product) => product.description === description)!.upc;
}

/**
 * The fake, with searches a test can hold back (until released) or refuse
 * past a budget, as Kroger does once the day's calls are spent.
 */
class ScriptedFake extends FakeKrogerClient {
  /** Searches for these terms wait for `release`. */
  held = new Set<string>();
  /** How many more searches succeed; null for no limit. Past it, each throws `budget`. */
  searchesLeft: number | null = null;
  private releases: (() => void)[] = [];
  /** Settles once every held search has answered. */
  heldDone: Promise<unknown> = Promise.resolve();

  release(): void {
    for (const release of this.releases.splice(0)) release();
  }

  override async searchProducts(query: { term: string; locationId: string; limit?: number }, signal?: AbortSignal) {
    if (this.searchesLeft !== null) {
      if (this.searchesLeft <= 0) {
        this.calls.push({ method: "searchProducts", term: query.term, locationId: query.locationId });
        throw new KrogerError("budget");
      }
      this.searchesLeft--;
    }
    if (this.held.has(query.term)) {
      const gate = new Promise<void>((resolve) => this.releases.push(resolve));
      const answer = gate.then(() => super.searchProducts(query));
      this.heldDone = Promise.all([this.heldDone, answer]);
      return answer;
    }
    return super.searchProducts(query, signal);
  }
}

let app: FastifyInstance;
let fake: ScriptedFake;
let alice: TestUserSession;
let bob: TestUserSession;
let ipCounter = 0;

beforeAll(async () => {
  fake = new ScriptedFake();
  app = await startTestServer({ kroger: fake });
});

afterAll(async () => {
  await stopTestServer();
});

beforeEach(async () => {
  await resetDb();
  fake.calls.length = 0;
  fake.held.clear();
  fake.searchesLeft = null;
  alice = await createUserSession(app);
  bob = await createUserSession(app);
});

function as(user: TestUserSession, instance: FastifyInstance = app) {
  const { cookies } = user;
  const remoteAddress = `10.30.${Math.floor(++ipCounter / 250) % 250}.${(ipCounter % 250) + 1}`;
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
): Promise<Recipe> {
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
  return response.json<Recipe>();
}

async function recipeDeals(user: TestUserSession, instance: FastifyInstance = app) {
  return as(user, instance).get("/api/recipe-deals");
}

async function answer(user: TestUserSession, instance: FastifyInstance = app): Promise<RecipeDealsResponse> {
  const response = await recipeDeals(user, instance);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<RecipeDealsResponse>();
}

function searches(client: FakeKrogerClient = fake) {
  return client.calls.filter((call) => call.method === "searchProducts");
}

/** Makes `client`'s first search after the store lookup fail with `fault`; returns the undo. */
function failFirstSearch(client: FakeKrogerClient, fault: Parameters<FakeKrogerClient["failNext"]>[0]): () => void {
  const getStore = client.getStore.bind(client);
  client.getStore = async (locationId, signal) => {
    const store = await getStore(locationId, signal);
    client.failNext(fault);
    return store;
  };
  return () => {
    client.getStore = getStore;
  };
}

/** An app on the same database, for a test that needs other settings; closed by the test. */
async function otherApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const instance = buildApp(options);
  await instance.ready();
  return instance;
}

describe("GET /api/recipe-deals", () => {
  it("needs a session", async () => {
    expect((await app.inject({ method: "GET", url: "/api/recipe-deals" })).statusCode).toBe(401);
  });

  describe("store problems", () => {
    it("is a 409 when no store is chosen, without asking Kroger", async () => {
      await saveRecipe(alice, "Thighs", ["chicken thighs"]);
      const response = await recipeDeals(alice);
      expect(response.statusCode).toBe(409);
      expect(response.headers["cache-control"]).toBe("no-store");
      expect(response.json()).toMatchObject({ message: "Choose your Kroger store first" });
      expect(fake.calls).toEqual([]);
    });

    it("is a 409 when Kroger no longer knows the stored store, or it has no time zone", async () => {
      await saveRecipe(alice, "Thighs", ["chicken thighs"]);
      for (const locationId of ["00000099", NO_ZONE.locationId]) {
        await setKrogerLocationId(alice.userId, locationId);
        const response = await recipeDeals(alice);
        expect(response.statusCode, locationId).toBe(409);
        expect(response.json()).toMatchObject({ message: "Your store is no longer listed; choose it again" });
      }
      expect(searches()).toEqual([]);
    });

    it("is a 409 when the user turned Kroger off, without asking Kroger, though a store is saved", async () => {
      await saveRecipe(alice, "Thighs", ["chicken thighs"]);
      await setKrogerLocationId(alice.userId, NEW_YORK.locationId);
      expect((await as(alice).patch("/api/profile", { krogerOptOut: true })).statusCode).toBe(200);
      const response = await recipeDeals(alice);
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ message: "Kroger is turned off in your preferences" });
      expect(fake.calls).toEqual([]);
    });

    it("is a 503 when the store can't be looked up", async () => {
      await setKrogerLocationId(alice.userId, NEW_YORK.locationId);
      fake.failNext({ kind: "unavailable" });
      const response = await recipeDeals(alice);
      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({ message: "Kroger isn't answering right now; try again later" });
    });
  });

  describe("ranking", () => {
    beforeEach(async () => {
      await setKrogerLocationId(alice.userId, NEW_YORK.locationId);
    });

    it("ranks a recipe with chicken thighs and an onion on sale above one with only an onion", async () => {
      const soup = await saveRecipe(alice, "Onion soup", ["onion", "beef broth"]);
      const thighs = await saveRecipe(alice, "Thighs and onions", ["chicken thighs", "onion"]);

      const response = await recipeDeals(alice);
      expect(response.statusCode).toBe(200);
      expect(response.headers["cache-control"]).toBe("no-store");
      const body = response.json<RecipeDealsResponse>();

      expect(body).toMatchObject({
        store: { name: NEW_YORK.name },
        partial: false,
        termsSkipped: 0,
        showSavings: true,
      });
      expect(body.termsChecked).toBe(searches().length);
      expect(body.recipes.map((recipe) => [recipe.recipeId, recipe.onSaleCount, recipe.mainCount])).toEqual([
        [thighs.id, 2, 2],
        [soup.id, 1, 1],
      ]);
      // Marks name the lines by id, and carry the recipe's version.
      expect(body.recipes[0].onSale).toEqual(
        thighs.ingredients.map((ingredient) => ({
          ingredientId: ingredient.id,
          itemKey: ingredient.name === "onion" ? "onion" : "chicken thigh",
        })),
      );
      expect(body.recipes[0].updatedAt).toBe(thighs.updatedAt);
      expect(Object.keys(body.deals).sort()).toEqual(["chicken thigh", "onion"]);
      // The near miss ("chicken thigh seasoning") is no chicken thigh deal.
      expect(body.deals["chicken thigh"].map((deal) => deal.description)).not.toContain(
        "Spice Trail Chicken Thigh Seasoning",
      );
      expect(new Date(body.checkedAt).getTime()).toBeLessThanOrEqual(Date.now());
    });

    it("never marks a recipe for a sale on cheese, eggs or olive oil, or on a bulk ingredient", async () => {
      await saveRecipe(alice, "Frittata", ["cheddar cheese", "eggs", "olive oil", { name: "onion", bulk: true }]);

      const body = await answer(alice);
      expect(body).toMatchObject({ recipes: [], deals: {}, termsChecked: 0, partial: false });
      // None of them is a main ingredient, so none is searched.
      expect(searches()).toEqual([]);
    });

    it("answers an empty list for a user with no recipes", async () => {
      expect(await answer(alice)).toMatchObject({ recipes: [], deals: {}, termsChecked: 0, termsSkipped: 0 });
    });

    it("with 'pasta: always gluten-free', only the gluten-free pasta's sale marks a pasta recipe", async () => {
      await saveRecipe(alice, "Spaghetti night", ["spaghetti"]);
      const before = await answer(alice);
      expect(before.deals.spaghetti.map((deal) => deal.productId)).toEqual([
        upcOf("Pasta Nonna Spaghetti"),
        upcOf("Pasta Nonna Gluten Free Spaghetti"),
      ]);

      const rule = await as(alice).patch("/api/profile", {
        productTypeRules: [{ productTypeKey: "pasta", require: ["glutenFree"] }],
      });
      expect(rule.statusCode, rule.body).toBe(200);

      const after = await answer(alice);
      expect(after.deals.spaghetti).toEqual([
        expect.objectContaining({
          productId: upcOf("Pasta Nonna Gluten Free Spaghetti"),
          tags: ["glutenFree"],
          notes: ["Labeled gluten-free, as your rule requires"],
        }),
      ]);
      expect(after.recipes).toHaveLength(1);
    });

    it("puts the user's usual product first within an item", async () => {
      await saveRecipe(alice, "Thighs", ["chicken thighs"]);
      const usual = upcOf("Meadowbrook Bone-In Chicken Thighs");
      const before = await answer(alice);
      expect(before.deals["chicken thigh"][0].productId).not.toBe(usual);

      const bought = await as(alice).post("/api/purchases/bulk", {
        requestId: randomUUID(),
        entries: [{ name: "chicken thighs", brand: "Meadowbrook", upc: usual }],
      });
      expect(bought.statusCode, bought.body).toBe(201);

      const after = await answer(alice);
      expect(after.deals["chicken thigh"][0]).toMatchObject({
        productId: usual,
        usual: true,
        notes: ["Your usual"],
      });
    });
  });

  describe("Kroger's data", () => {
    beforeEach(async () => {
      await setKrogerLocationId(alice.userId, NEW_YORK.locationId);
    });

    it("comes through byte for byte: brand, description, size, sold-by and both prices", async () => {
      await saveRecipe(alice, "Everything", ["chicken thighs", "onion", "spaghetti", "roma tomatoes", "broccoli"]);
      const body = await answer(alice);

      const deals = Object.values(body.deals).flat();
      expect(deals.length).toBeGreaterThan(5);
      for (const deal of deals) {
        const spec = FAKE_PRODUCTS.find((product) => product.upc === deal.productId)!;
        expect(deal).toMatchObject({
          brand: spec.brand,
          description: spec.description,
          size: spec.size,
          soldBy: spec.soldBy,
          promoPrice: spec.promo!.price,
          regularPrice: spec.regular,
        });
        expect(Object.keys(deal)).not.toContain("discount");
      }
    });

    it("leaves the regular price out when savings are off", async () => {
      const noSavings = await otherApp({ kroger: new FakeKrogerClient(), recipeDeals: { showSavings: false } });
      try {
        const user = await createUserSession(noSavings);
        await setKrogerLocationId(user.userId, NEW_YORK.locationId);
        await saveRecipe(user, "Thighs", ["chicken thighs"], noSavings);

        const body = await answer(user, noSavings);
        expect(body.showSavings).toBe(false);
        const deals = Object.values(body.deals).flat();
        expect(deals.length).toBeGreaterThan(0);
        expect(deals.every((deal) => deal.regularPrice === null)).toBe(true);
        // The ranking still uses the discount: the cheapest promo isn't simply first.
        expect(body.recipes).toHaveLength(1);
      } finally {
        await noSavings.close();
      }
    });
  });

  describe("the cache", () => {
    it("makes no Kroger call for a second request within its life, and two users at one store share it", async () => {
      const inner = new FakeKrogerClient();
      const cached = await otherApp({ kroger: withKrogerCache(inner) });
      try {
        const first = await createUserSession(cached);
        const second = await createUserSession(cached);
        for (const user of [first, second]) {
          await setKrogerLocationId(user.userId, NEW_YORK.locationId);
          await saveRecipe(user, "Thighs and onions", ["chicken thighs", "onion"], cached);
        }

        const a = await answer(first, cached);
        const searched = searches(inner).length;
        expect(searched).toBe(2);

        const again = await answer(first, cached);
        const other = await answer(second, cached);
        expect(searches(inner)).toHaveLength(searched);
        // Both read the prices the first request did, and say when.
        expect(again.checkedAt).toBe(a.checkedAt);
        expect(other.checkedAt).toBe(a.checkedAt);
        expect(other.deals).toEqual(a.deals);
      } finally {
        await cached.close();
      }
    });

    it("searches once when the same user asks twice at the same time", async () => {
      await setKrogerLocationId(alice.userId, NEW_YORK.locationId);
      await saveRecipe(alice, "Thighs and onions", ["chicken thighs", "onion"]);
      fake.delayMs = 20;
      try {
        const [one, two] = await Promise.all([answer(alice), answer(alice)]);
        expect(searches()).toHaveLength(2);
        expect(two.recipes).toEqual(one.recipes);
      } finally {
        fake.delayMs = 0;
      }
    });
  });

  describe("partial answers", () => {
    it("answers at the time limit with what's done, and finishes the rest behind it into the cache", async () => {
      const scripted = new ScriptedFake();
      const limited = await otherApp({ kroger: withKrogerCache(scripted), recipeDeals: { timeLimitMs: 50 } });
      try {
        const user = await createUserSession(limited);
        await setKrogerLocationId(user.userId, NEW_YORK.locationId);
        await saveRecipe(user, "Thighs and onions", ["chicken thighs", "onion"], limited);
        scripted.held.add("onion");

        const partial = await answer(user, limited);
        expect(partial).toMatchObject({ partial: true, termsChecked: 1, termsSkipped: 1 });
        expect(partial.recipes).toEqual([expect.objectContaining({ onSaleCount: 1, mainCount: 2 })]);
        expect(Object.keys(partial.deals)).toEqual(["chicken thigh"]);

        // The held search finishes after the answer, and fills the cache.
        scripted.release();
        await scripted.heldDone;
        await new Promise((resolve) => setImmediate(resolve));
        const calls = searches(scripted).length;

        const full = await answer(user, limited);
        expect(searches(scripted)).toHaveLength(calls);
        expect(full).toMatchObject({ partial: false, termsChecked: 2, termsSkipped: 0 });
        expect(full.recipes).toEqual([expect.objectContaining({ onSaleCount: 2, mainCount: 2 })]);
      } finally {
        scripted.release();
        await limited.close();
      }
    });

    it("stops searching when the budget is spent, and answers with what's done", async () => {
      await setKrogerLocationId(alice.userId, NEW_YORK.locationId);
      await saveRecipe(alice, "Everything", [
        "chicken thighs",
        "onion",
        "spaghetti",
        "roma tomatoes",
        "broccoli",
        "zucchini",
      ]);
      fake.searchesLeft = 4;

      const body = await answer(alice);
      expect(body).toMatchObject({ partial: true, termsChecked: 4, termsSkipped: 2 });
      // At most the searches in flight when the budget ran out were sent; none started after.
      expect(searches().length).toBeLessThanOrEqual(6);
    });

    it("is a 503 when the budget is spent before any search finishes", async () => {
      await setKrogerLocationId(alice.userId, NEW_YORK.locationId);
      await saveRecipe(alice, "Thighs and onions", ["chicken thighs", "onion"]);
      fake.searchesLeft = 0;

      const response = await recipeDeals(alice);
      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({ message: "Sale checks are busy; try again later" });
    });

    it("is a 503 with Kroger's retry-after when its rate limit stops the run before any search finishes", async () => {
      await setKrogerLocationId(alice.userId, NEW_YORK.locationId);
      await saveRecipe(alice, "Thighs", ["chicken thighs"]);
      const undo = failFirstSearch(fake, { kind: "rateLimited", retryAfterMs: 29_500 });
      try {
        const response = await recipeDeals(alice);
        expect(response.statusCode).toBe(503);
        expect(response.headers["retry-after"]).toBe("30");
        expect(response.json()).toMatchObject({ message: "Sale checks are busy; try again later" });
      } finally {
        undo();
      }
    });

    it("is a 503, not a 502, when time runs out with one term refused and the rest still searching", async () => {
      const scripted = new ScriptedFake();
      const limited = await otherApp({ kroger: scripted, recipeDeals: { timeLimitMs: 50 } });
      try {
        const user = await createUserSession(limited);
        await setKrogerLocationId(user.userId, NEW_YORK.locationId);
        await saveRecipe(user, "Thighs and onions", ["chicken thighs", "onion"], limited);
        scripted.held.add("onion");
        // A held search asks the fake only once released, so the refusal goes to the other.
        failFirstSearch(scripted, { kind: "badRequest" });

        const response = await recipeDeals(user, limited);
        expect(response.statusCode).toBe(503);
        expect(response.json()).toMatchObject({ message: "Kroger isn't answering right now; try again later" });
      } finally {
        scripted.release();
        await limited.close();
      }
    });

    it("joins a run that has answered but is still searching, rather than searching again", async () => {
      const scripted = new ScriptedFake();
      const limited = await otherApp({ kroger: scripted, recipeDeals: { timeLimitMs: 50 } });
      try {
        const user = await createUserSession(limited);
        await setKrogerLocationId(user.userId, NEW_YORK.locationId);
        await saveRecipe(user, "Thighs and onions", ["chicken thighs", "onion"], limited);
        scripted.held.add("onion");

        expect(await answer(user, limited)).toMatchObject({ partial: true, termsChecked: 1 });
        // The fake logs a held search only once it's released: this is the chicken thighs search.
        expect(searches(scripted)).toHaveLength(1);

        // The held search is still going: a reload waits on it, at its own time limit, and searches nothing.
        expect(await answer(user, limited)).toMatchObject({ partial: true, termsChecked: 1 });
        expect(searches(scripted)).toHaveLength(1);

        // Once the run is done, the next request starts its own (this fake has no cache).
        scripted.held.clear();
        scripted.release();
        await scripted.heldDone;
        await new Promise((resolve) => setImmediate(resolve));
        expect(searches(scripted)).toHaveLength(2);
        expect(await answer(user, limited)).toMatchObject({ partial: false, termsChecked: 2 });
        expect(searches(scripted)).toHaveLength(4);
      } finally {
        scripted.release();
        await limited.close();
      }
    });

    it("joins a run for the same terms in another order, as a recipe save can reorder them", async () => {
      const scripted = new ScriptedFake();
      const limited = await otherApp({ kroger: scripted, recipeDeals: { timeLimitMs: 50 } });
      try {
        const user = await createUserSession(limited);
        await setKrogerLocationId(user.userId, NEW_YORK.locationId);
        await saveRecipe(user, "Thighs and onions", ["chicken thighs", "onion"], limited);
        scripted.held.add("onion");
        expect(await answer(user, limited)).toMatchObject({ partial: true, termsChecked: 1 });
        expect(searches(scripted)).toHaveLength(1);

        // A second onion recipe puts onion first; the set of terms is the same.
        await saveRecipe(user, "Onion soup", ["onion"], limited);
        expect(await answer(user, limited)).toMatchObject({ partial: true, termsChecked: 1 });
        expect(searches(scripted)).toHaveLength(1);
      } finally {
        scripted.held.clear();
        scripted.release();
        await limited.close();
      }
    });

    it("skips a term whose search fails, without a retry", async () => {
      await setKrogerLocationId(alice.userId, NEW_YORK.locationId);
      await saveRecipe(alice, "Thighs and onions", ["chicken thighs", "onion"]);
      fake.calls.length = 0;
      // The store lookup is the first call; the next, the first search, fails.
      const getStore = fake.getStore.bind(fake);
      fake.getStore = async (locationId, signal) => {
        const store = await getStore(locationId, signal);
        fake.failNext({ kind: "unavailable" });
        return store;
      };
      try {
        const body = await answer(alice);
        expect(body).toMatchObject({ partial: true, termsChecked: 1, termsSkipped: 1 });
        expect(searches()).toHaveLength(2);
      } finally {
        fake.getStore = getStore;
      }
    });
  });

  describe("nothing stored", () => {
    it("writes nothing to Mongo", async () => {
      await setKrogerLocationId(alice.userId, NEW_YORK.locationId);
      await saveRecipe(alice, "Thighs and onions", ["chicken thighs", "onion"]);
      const snapshot = async () => {
        const db = getDb();
        const collections = (await db.listCollections({}, { nameOnly: true }).toArray())
          .map((collection) => collection.name)
          .sort();
        const documents = await Promise.all(
          collections.map(async (name) => [name, await db.collection(name).find().toArray()] as const),
        );
        return { collections, documents: JSON.stringify(documents) };
      };

      const before = await snapshot();
      const body = await answer(alice);
      expect(body.recipes).toHaveLength(1);
      expect(await snapshot()).toEqual(before);
    });
  });

  describe("limits and modes", () => {
    it("is rate limited per user, 20 a minute", async () => {
      for (let i = 0; i < 20; i++) {
        expect((await recipeDeals(alice)).statusCode).toBe(409);
      }
      expect((await recipeDeals(alice)).statusCode).toBe(429);
      // Counted per user, not per address.
      expect((await recipeDeals(bob)).statusCode).toBe(409);
    });

    it("off: the route is a 404", async () => {
      const off = await otherApp({ kroger: null });
      try {
        const user = await createUserSession(off);
        expect((await off.inject({ method: "GET", url: "/api/recipe-deals", cookies: user.cookies })).statusCode).toBe(
          404,
        );
      } finally {
        await off.close();
      }
    });
  });

  describe("request logs", () => {
    it("carry counts and the route pattern, never a term, an item or the store id", async () => {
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

        expect((await answer(user, logged)).recipes).toHaveLength(1);
        // A failed search shows only in the counts.
        const getStore = logFake.getStore.bind(logFake);
        logFake.getStore = async (locationId, signal) => {
          const store = await getStore(locationId, signal);
          logFake.failNext({ kind: "badRequest" });
          return store;
        };
        expect((await answer(user, logged)).partial).toBe(true);

        const output = lines.join("\n");
        expect(output).toContain('"url":"/api/recipe-deals"');
        expect(output).toContain("Recipe deals answered");
        for (const secret of ["chicken", "onion", "Thighs"]) {
          expect(output).not.toContain(secret);
        }
        // The store id as a whole number: its digits can turn up inside a timing, like 6.400000001.
        expect(output).not.toMatch(new RegExp(`(?<![\\d.])${NEW_YORK.locationId}(?!\\d)`));
      } finally {
        await logged.close();
      }
    });
  });
});
