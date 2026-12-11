import { Writable } from "node:stream";

import type { FastifyInstance } from "fastify";
import { ObjectId } from "mongodb";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { Recipe } from "@todo-app/shared";

import { buildApp, type BuildAppOptions } from "../src/app";
import { llmUsageCollection, recipesCollection, type RecipeDocument } from "../src/db/collections";
import { FakeLlmClient } from "../src/lib/adapters/llm/fake";
import { utcMonth } from "../src/lib/adapters/llm/usage";
import {
  CUISINE_SWEEP_BATCH,
  CUISINE_SWEEP_INTERVAL_MS,
  cuisineInputHash,
  cuisineRetryDelayMs,
  sweepCuisines,
} from "../src/modules/recipes/cuisine";
import {
  createUserSession,
  originHeaders,
  resetDb,
  startTestServer,
  stopTestServer,
  type TestUserSession,
} from "./helpers/server";

let app: FastifyInstance;
let llm: FakeLlmClient;
let alice: TestUserSession;
let bob: TestUserSession;
let ipCounter = 0;

beforeAll(async () => {
  llm = new FakeLlmClient();
  app = await startTestServer({ llm });
});

afterAll(async () => {
  await stopTestServer();
});

beforeEach(async () => {
  await resetDb();
  llm.calls.length = 0;
  llm.setDelay("cuisine", 0);
  alice = await createUserSession(app);
  bob = await createUserSession(app);
});

// Before the next test's reset: a tag still running would write into its clean database. A test that
// failed holding a call would leave the wait, and every test after it, hanging.
afterEach(async () => {
  for (const release of holds.splice(0)) release();
  await tagged();
});

const holds: Array<() => void> = [];

/** Holds the next cuisine call until the returned function lets it answer (see FakeLlmTransport.holdNext). */
function holdNextTag(): () => void {
  const release = llm.holdNext("cuisine");
  holds.push(release);
  return release;
}

function as(user: TestUserSession, instance: FastifyInstance = app) {
  const { cookies } = user;
  const remoteAddress = `10.50.${Math.floor(++ipCounter / 250) % 250}.${(ipCounter % 250) + 1}`;
  return {
    get: (url: string) => instance.inject({ method: "GET", url, cookies, remoteAddress }),
    post: (url: string, payload: Record<string, unknown>) =>
      instance.inject({ method: "POST", url, headers: originHeaders, cookies, payload, remoteAddress }),
    patch: (url: string, payload: Record<string, unknown>) =>
      instance.inject({ method: "PATCH", url, headers: originHeaders, cookies, payload, remoteAddress }),
  };
}

function lines(names: string[]) {
  return names.map((name) => ({ name, quantity: "1", storeQuantity: "1" }));
}

async function create(
  user: TestUserSession,
  name: string,
  ingredients: string[],
  extra: Record<string, unknown> = {},
  instance: FastifyInstance = app,
): Promise<Recipe> {
  const response = await as(user, instance).post("/api/recipes", {
    name,
    servings: 2,
    instructions: [],
    ingredients: lines(ingredients),
    ...extra,
  });
  expect(response.statusCode, response.body).toBe(201);
  return response.json<Recipe>();
}

async function patch(user: TestUserSession, id: string, changes: Record<string, unknown>): Promise<Recipe> {
  const response = await as(user).patch(`/api/recipes/${id}`, changes);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<Recipe>();
}

async function saved(user: TestUserSession, id: string, instance: FastifyInstance = app): Promise<Recipe> {
  const response = await as(user, instance).get("/api/recipes");
  expect(response.statusCode, response.body).toBe(200);
  return response.json<{ recipes: Recipe[] }>().recipes.find((recipe) => recipe.id === id)!;
}

/** Waits for the tags the saves so far scheduled: they start once each response is sent. */
async function tagged(instance: FastifyInstance = app): Promise<void> {
  for (let round = 0; round < 3; round++) {
    await new Promise((resolve) => setImmediate(resolve));
    await instance.cuisineTagger?.idle();
  }
}

function cuisineCalls(client: FakeLlmClient = llm) {
  return client.calls.filter((call) => call.kind === "cuisine");
}

function stored(id: ObjectId | string) {
  return recipesCollection().findOne({ _id: new ObjectId(id) });
}

/** This month's spending so far: a user's, or with null the app's, every user's together. */
async function spent(userId: ObjectId | null, costMicros: number) {
  await llmUsageCollection().insertOne({
    month: utcMonth(new Date()),
    userId,
    calls: {},
    inputTokens: 0,
    outputTokens: 0,
    costMicros,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
}

/** A recipe as one saved before T3 left it: no cuisine fields at all. */
async function insertLegacy(user: TestUserSession, name: string, ingredients: string[], updatedAt = new Date()) {
  const _id = new ObjectId();
  const doc: RecipeDocument = {
    _id,
    userId: user.userId,
    name,
    servings: 2,
    instructions: [],
    ingredients: ingredients.map((ingredient) => ({
      id: new ObjectId().toHexString(),
      recipeId: _id.toHexString(),
      name: ingredient,
      quantity: "1",
      storeQuantity: "1",
      bulk: false,
    })),
    slot: null,
    createdAt: updatedAt,
    updatedAt,
  };
  await recipesCollection().insertOne(doc);
  return _id;
}

describe("recipe cuisine", () => {
  describe("on save", () => {
    it("tags a new recipe once the save has answered, through the extraction model", async () => {
      const recipe = await create(alice, "Fish Tacos", ["corn tortillas", "cod"]);
      // The save doesn't wait for the model.
      expect(recipe).toMatchObject({ cuisine: null, cuisineSource: null });

      await tagged();
      expect(await saved(alice, recipe.id)).toMatchObject({ cuisine: "mexican", cuisineSource: "model" });
      expect(cuisineCalls()).toEqual([expect.objectContaining({ kind: "cuisine", model: "claude-haiku-5-5" })]);
      expect(cuisineCalls()[0].request).toMatchObject({ tier: "extraction", effort: "low" });
    });

    it("tells the model the name and the ingredient names, and nothing else", async () => {
      const response = await as(alice).post("/api/recipes", {
        name: "Ginger Greens",
        servings: 7,
        instructions: ["Whisk slowly until glossy"],
        ingredients: [{ name: "bok choy", quantity: "13 heads", storeQuantity: "17 bunches" }],
        slot: "dinner",
      });
      expect(response.statusCode, response.body).toBe(201);
      await tagged();

      const [call] = cuisineCalls();
      const sent = JSON.stringify(call.request.content);
      expect(sent).toContain("Ginger Greens");
      expect(sent).toContain("bok choy");
      for (const withheld of ["Whisk", "13 heads", "17 bunches", '"7"', "dinner", alice.userId.toHexString()]) {
        expect(sent).not.toContain(withheld);
      }
      expect(call.request.system).not.toContain("Ginger");
    });

    it("tags again when the name or the ingredients change, and not for amounts, steps, servings, type or case", async () => {
      const recipe = await create(alice, "Plain Supper", ["chicken"]);
      await tagged();
      expect(cuisineCalls()).toHaveLength(1);
      expect(await saved(alice, recipe.id)).toMatchObject({ cuisine: "american" });

      // Nothing the model reads changed.
      await patch(alice, recipe.id, {
        servings: 6,
        instructions: ["Roast it"],
        slot: "lunch",
        ingredients: [{ name: "Chicken", quantity: "2 lbs", storeQuantity: "3 lbs" }],
      });
      await patch(alice, recipe.id, { name: "  plain   SUPPER " });
      await tagged();
      expect(cuisineCalls()).toHaveLength(1);

      // Other ingredients.
      await patch(alice, recipe.id, { ingredients: lines(["chicken", "soy sauce"]) });
      await tagged();
      expect(cuisineCalls()).toHaveLength(2);
      expect(await saved(alice, recipe.id)).toMatchObject({ cuisine: "chinese", cuisineSource: "model" });

      // Another name: the name is the strongest clue the model has.
      await patch(alice, recipe.id, { name: "Taco Tuesday" });
      await tagged();
      expect(cuisineCalls()).toHaveLength(3);
      expect(await saved(alice, recipe.id)).toMatchObject({ cuisine: "mexican" });
    });

    it("never replaces a cuisine the user chose, a cleared one included", async () => {
      const chosen = await create(alice, "Noodle Bowl", ["rice noodles", "soy sauce"], { cuisine: "thai" });
      expect(chosen).toMatchObject({ cuisine: "thai", cuisineSource: "user" });
      await patch(alice, chosen.id, { ingredients: lines(["tortillas"]) });
      await tagged();
      expect(cuisineCalls()).toEqual([]);
      expect(await saved(alice, chosen.id)).toMatchObject({ cuisine: "thai", cuisineSource: "user" });

      // Changing a model's tag in the editor makes it the user's.
      const tagged1 = await create(alice, "Weeknight Pasta", ["pasta"]);
      await tagged();
      expect(await saved(alice, tagged1.id)).toMatchObject({ cuisine: "italian", cuisineSource: "model" });
      expect(await patch(alice, tagged1.id, { cuisine: null })).toMatchObject({ cuisine: null, cuisineSource: "user" });
      await patch(alice, tagged1.id, { name: "Pasta Night", ingredients: lines(["pasta", "parmesan"]) });
      await tagged();
      expect(cuisineCalls()).toHaveLength(1);
      expect(await saved(alice, tagged1.id)).toMatchObject({ cuisine: null, cuisineSource: "user" });
    });

    it("doesn't write a tag for a version of the recipe since edited, and tags the new one", async () => {
      const answerFirst = holdNextTag();
      const answerSecond = holdNextTag();
      const recipe = await create(alice, "Glazed Thighs", ["soy sauce", "chicken thighs"]);
      await expect.poll(() => cuisineCalls().length).toBe(1);
      // Saved while the model is asked about the soy sauce version.
      await patch(alice, recipe.id, { ingredients: lines(["tortillas", "chicken thighs"]) });

      // The second call is sent only once the first answer (Chinese) has been dealt with: it wasn't written.
      answerFirst();
      await expect.poll(() => cuisineCalls().length).toBe(2);
      expect(await stored(recipe.id)).toMatchObject({ cuisine: null, cuisineSource: null, cuisineTaggedHash: null });

      answerSecond();
      await tagged();
      expect(await saved(alice, recipe.id)).toMatchObject({ cuisine: "mexican", cuisineSource: "model" });
    });

    it("doesn't write a tag over a cuisine the user chose while the model was asked", async () => {
      const answer = holdNextTag();
      const recipe = await create(alice, "Glazed Thighs", ["soy sauce", "chicken thighs"]);
      await expect.poll(() => cuisineCalls().length).toBe(1);
      await patch(alice, recipe.id, { cuisine: "korean" });

      answer();
      await tagged();
      expect(cuisineCalls()).toHaveLength(1);
      expect(await saved(alice, recipe.id)).toMatchObject({ cuisine: "korean", cuisineSource: "user" });
      // The model's answer came after the user's choice, and nothing of it was written.
      expect(await stored(recipe.id)).toMatchObject({ cuisineTaggedHash: null });
    });

    it("tags two recipes saved at once, one call at a time", async () => {
      llm.setDelay("cuisine", 20);
      const [first, second] = await Promise.all([
        create(alice, "Taco Night", ["tortillas"]),
        create(alice, "Pasta Night", ["pasta"]),
      ]);
      await tagged();
      expect(cuisineCalls()).toHaveLength(2);
      expect((await saved(alice, first.id)).cuisine).toBe("mexican");
      expect((await saved(alice, second.id)).cuisine).toBe("italian");
    });

    it("refuses an unknown cuisine", async () => {
      const response = await as(alice).post("/api/recipes", {
        name: "Mystery",
        servings: 2,
        instructions: [],
        ingredients: [],
        cuisine: "martian",
      });
      expect(response.statusCode).toBe(400);
    });

    it("leaves the recipe as it was when the call fails, is refused or is over budget", async () => {
      for (const as of ["unavailable", "refused", "invalid", "budget"] as const) {
        llm.failNext({ kind: "cuisine", as });
        const recipe = await create(alice, `Taco ${as}`, ["tortillas"]);
        await tagged();
        expect(await saved(alice, recipe.id)).toMatchObject({ cuisine: null, cuisineSource: null });
        // A failure is the recipe's, so it waits to be asked again; a spent budget isn't.
        expect((await stored(recipe.id))?.cuisineFailures).toBe(as === "budget" ? undefined : 1);
      }
      expect(cuisineCalls()).toHaveLength(4);
    });

    it("asks about a recipe waiting to retry once a save changes what the model reads, and not before", async () => {
      llm.failNext({ kind: "cuisine", as: "refused" });
      const recipe = await create(alice, "Plain Supper", ["chicken"]);
      await tagged();
      expect(cuisineCalls()).toHaveLength(1);

      await patch(alice, recipe.id, { servings: 4 });
      await tagged();
      expect(cuisineCalls()).toHaveLength(1);

      // Another version, so its failures start over.
      await patch(alice, recipe.id, { name: "Taco Supper" });
      expect(await stored(recipe.id)).not.toHaveProperty("cuisineFailures");
      await tagged();
      expect(cuisineCalls()).toHaveLength(2);
      expect(await saved(alice, recipe.id)).toMatchObject({ cuisine: "mexican", cuisineSource: "model" });
    });
  });

  describe("metering and the budget", () => {
    it("meters each call against the recipe's owner", async () => {
      await create(alice, "Taco Night", ["tortillas"]);
      await tagged();
      const row = await llmUsageCollection().findOne({ month: utcMonth(new Date()), userId: alice.userId });
      expect(row).toMatchObject({ calls: { cuisine: 1 } });
      expect(row!.costMicros).toBeGreaterThan(0);
    });

    it("refuses the call once the user's budget is spent, and leaves the recipe for the sweep", async () => {
      await spent(alice.userId, 3_000_000);
      const recipe = await create(alice, "Taco Night", ["tortillas"]);
      await tagged();
      // Refused before anything was sent.
      expect(cuisineCalls()).toEqual([]);
      expect(await saved(alice, recipe.id)).toMatchObject({ cuisine: null, cuisineSource: null });
    });
  });

  describe("the sweep", () => {
    function sweep(limit?: number) {
      return sweepCuisines({ tagger: app.cuisineTagger!, llm, limit });
    }

    it("tags recipes saved before cuisines, which read as null until then", async () => {
      const id = await insertLegacy(alice, "Taco Night", ["tortillas"]);
      expect(await saved(alice, id.toHexString())).toMatchObject({ cuisine: null, cuisineSource: null });

      expect(await sweep()).toMatchObject({ tagged: 1, failed: 0 });
      expect(await saved(alice, id.toHexString())).toMatchObject({ cuisine: "mexican", cuisineSource: "model" });
      const stored = await recipesCollection().findOne({ _id: id });
      expect(stored).toMatchObject({
        cuisineInputHash: cuisineInputHash({ name: "Taco Night", ingredients: [{ name: "tortillas" }] }),
      });
      expect(stored!.cuisineTaggedHash).toBe(stored!.cuisineInputHash);

      // Nothing left to do.
      expect(await sweep()).toMatchObject({ tagged: 0 });
      expect(cuisineCalls()).toHaveLength(1);
    });

    it("asks about at most CUISINE_SWEEP_BATCH recipes a pass, the longest unchanged first", async () => {
      const start = Date.parse("2026-01-01T00:00:00Z");
      const ids: ObjectId[] = [];
      for (let index = 0; index < CUISINE_SWEEP_BATCH + 5; index++) {
        ids.push(await insertLegacy(alice, `Supper ${index}`, ["chicken"], new Date(start + index * 60_000)));
      }

      expect(await sweep()).toMatchObject({ tagged: CUISINE_SWEEP_BATCH });
      const untagged = await recipesCollection()
        .find({ userId: alice.userId, cuisineSource: { $exists: false } })
        .toArray();
      expect(untagged.map((recipe) => recipe._id.toHexString()).sort()).toEqual(
        ids
          .slice(CUISINE_SWEEP_BATCH)
          .map((id) => id.toHexString())
          .sort(),
      );

      expect(await sweep()).toMatchObject({ tagged: 5 });
    });

    it("passes over a user whose budget is spent, and tags everyone else's", async () => {
      await spent(alice.userId, 3_000_000);
      // Alice's are the oldest, so a pass that didn't pass over her would spend its batch on her.
      const old = new Date("2026-01-01T00:00:00Z");
      for (let index = 0; index < 3; index++) await insertLegacy(alice, `Taco ${index}`, ["tortillas"], old);
      const bobs = await insertLegacy(bob, "Pasta Night", ["pasta"]);

      expect(await sweep(2)).toMatchObject({ tagged: 1, usersOverBudget: 1, appBudgetSpent: false });
      expect(await saved(bob, bobs.toHexString())).toMatchObject({ cuisine: "italian" });
      expect(cuisineCalls().length).toBe(1);
    });

    it("ends the pass once the app's budget is spent, passing over no one", async () => {
      await spent(null, 20_000_000);
      await insertLegacy(alice, "Taco Night", ["tortillas"]);
      await insertLegacy(bob, "Pasta Night", ["pasta"]);
      const budgetLeft = vi.spyOn(llm, "budgetLeft");
      try {
        expect(await sweep()).toEqual({ tagged: 0, stale: 0, failed: 0, usersOverBudget: 0, appBudgetSpent: true });
        // Checked once, not once a user.
        expect(budgetLeft).toHaveBeenCalledTimes(1);
      } finally {
        budgetLeft.mockRestore();
      }
      expect(cuisineCalls()).toEqual([]);
    });

    it("waits half an hour after a failure, doubling with each one in a row, to at most a week", () => {
      expect([1, 2, 3, 4].map(cuisineRetryDelayMs)).toEqual([0.5, 1, 2, 4].map((hours) => hours * 3_600_000));
      // The next hourly pass asks again after a first failure.
      expect(cuisineRetryDelayMs(1)).toBeLessThan(CUISINE_SWEEP_INTERVAL_MS);
      expect(cuisineRetryDelayMs(9)).toBe(128 * 3_600_000);
      expect(cuisineRetryDelayMs(10)).toBe(7 * 24 * 3_600_000);
      expect(cuisineRetryDelayMs(500)).toBe(7 * 24 * 3_600_000);
    });

    it("asks about a failed recipe again once it's due, later after each failure, and starts over once tagged", async () => {
      const id = await insertLegacy(alice, "Taco Night", ["tortillas"]);
      // As if the wait had passed.
      const due = () =>
        recipesCollection().updateOne({ _id: id }, { $set: { cuisineRetryAt: new Date(Date.now() - 1) } });
      async function expectFailures(failures: number, sweepStarted: number, sweepEnded: number) {
        const recipe = await stored(id);
        expect(recipe).not.toHaveProperty("cuisineSource");
        expect(recipe).toMatchObject({
          cuisineFailures: failures,
          // Written with the failure, so a save of the same name and ingredients doesn't start over.
          cuisineInputHash: cuisineInputHash({ name: "Taco Night", ingredients: [{ name: "tortillas" }] }),
        });
        const wait = cuisineRetryDelayMs(failures);
        expect(recipe!.cuisineRetryAt!.getTime()).toBeGreaterThanOrEqual(sweepStarted + wait);
        expect(recipe!.cuisineRetryAt!.getTime()).toBeLessThanOrEqual(sweepEnded + wait);
      }

      llm.failNext({ kind: "cuisine", as: "refused" });
      let started = Date.now();
      expect(await sweep()).toMatchObject({ tagged: 0, failed: 1 });
      await expectFailures(1, started, Date.now());

      // Not asked about again until it's due.
      expect(await sweep()).toMatchObject({ tagged: 0, failed: 0 });
      expect(cuisineCalls()).toHaveLength(1);

      await due();
      llm.failNext({ kind: "cuisine", as: "invalid" });
      started = Date.now();
      expect(await sweep()).toMatchObject({ failed: 1 });
      await expectFailures(2, started, Date.now());

      await due();
      expect(await sweep()).toMatchObject({ tagged: 1, failed: 0 });
      expect(cuisineCalls()).toHaveLength(3);
      const recipe = await stored(id);
      expect(recipe).toMatchObject({ cuisine: "mexican", cuisineSource: "model" });
      expect(recipe).not.toHaveProperty("cuisineFailures");
      expect(recipe).not.toHaveProperty("cuisineRetryAt");
    });

    it("asks about recipes that have never failed before ones due to retry", async () => {
      // The oldest, so without the failures first it would take the pass's one call.
      const retrying = await insertLegacy(alice, "Taco Night", ["tortillas"], new Date("2026-01-01T00:00:00Z"));
      await recipesCollection().updateOne(
        { _id: retrying },
        { $set: { cuisineFailures: 3, cuisineRetryAt: new Date(Date.now() - 1) } },
      );
      const fresh = await insertLegacy(bob, "Pasta Night", ["pasta"]);

      expect(await sweep(1)).toMatchObject({ tagged: 1 });
      expect(await saved(bob, fresh.toHexString())).toMatchObject({ cuisine: "italian" });
      expect(await saved(alice, retrying.toHexString())).toMatchObject({ cuisine: null });
      // Its turn comes on a pass with room.
      expect(await sweep()).toMatchObject({ tagged: 1 });
      expect(await saved(alice, retrying.toHexString())).toMatchObject({ cuisine: "mexican" });
    });

    it("leaves recipes the user tagged, and ones already tagged", async () => {
      await create(alice, "Noodle Bowl", ["soy sauce"], { cuisine: "thai" });
      await create(alice, "Taco Night", ["tortillas"]);
      await tagged();
      llm.calls.length = 0;
      expect(await sweep()).toMatchObject({ tagged: 0, failed: 0 });
      expect(cuisineCalls()).toEqual([]);
    });
  });

  describe("with the model off", () => {
    it("asks nothing, and the user can still choose a cuisine", async () => {
      const off = buildApp({ llm: null });
      await off.ready();
      try {
        expect(off.cuisineTagger).toBeNull();
        const user = await createUserSession(off);
        const recipe = await create(user, "Taco Night", ["tortillas"], {}, off);
        expect(recipe).toMatchObject({ cuisine: null, cuisineSource: null });
        const response = await as(user, off).patch(`/api/recipes/${recipe.id}`, { cuisine: "greek" });
        expect(response.json()).toMatchObject({ cuisine: "greek", cuisineSource: "user" });
        expect(await saved(user, recipe.id, off)).toMatchObject({ cuisine: "greek" });
      } finally {
        await off.close();
      }
    });
  });

  describe("isolation", () => {
    it("can't set another user's cuisine, and tags each recipe for its owner only", async () => {
      const recipe = await create(alice, "Taco Night", ["tortillas"]);
      const refused = await as(bob).patch(`/api/recipes/${recipe.id}`, { cuisine: "greek" });
      expect(refused.statusCode).toBe(404);
      await tagged();
      expect(await saved(alice, recipe.id)).toMatchObject({ cuisine: "mexican", cuisineSource: "model" });
      expect(await llmUsageCollection().findOne({ userId: bob.userId })).toBeNull();
    });
  });

  describe("logs", () => {
    it("carry no recipe name, ingredient, prompt or answer", async () => {
      const lines: string[] = [];
      const stream = new Writable({
        write(chunk: Buffer, _encoding, callback) {
          lines.push(chunk.toString());
          callback();
        },
      });
      const logLlm = new FakeLlmClient({
        log: {
          info: (fields, message) => lines.push(JSON.stringify({ ...fields, message })),
          warn: (fields, message) => lines.push(JSON.stringify({ ...fields, message })),
        },
      });
      const logged = buildApp({ llm: logLlm, logger: { level: "trace", stream } } satisfies BuildAppOptions);
      await logged.ready();
      try {
        const user = await createUserSession(logged);
        await create(user, "Secret Lasagna", ["parmesan", "zucchini"], {}, logged);
        logLlm.failNext({ kind: "cuisine", as: "refused" });
        await create(user, "Hidden Tacos", ["tortillas"], {}, logged);
        await tagged(logged);
        await insertLegacy(user, "Covert Curry", ["ginger"]);
        await sweepCuisines({ tagger: logged.cuisineTagger!, llm: logLlm });

        const output = lines.join("\n");
        expect(output).toContain('"kind":"cuisine"');
        expect(output).toContain('"llmError":"refused"');
        for (const secret of ["Secret", "Lasagna", "parmesan", "zucchini", "Hidden", "tortillas", "Covert", "ginger"]) {
          expect(output).not.toContain(secret);
        }
        for (const answer of ["italian", "mexican", "chinese", "home cook"]) {
          expect(output).not.toContain(answer);
        }
      } finally {
        await logged.close();
      }
    });
  });

  describe("shutdown", () => {
    it("doesn't wait on a tag in flight", async () => {
      const slow = new FakeLlmClient();
      slow.setDelay("cuisine", 20_000);
      const instance = buildApp({ llm: slow });
      await instance.ready();
      const user = await createUserSession(instance);
      const recipe = await create(user, "Taco Night", ["tortillas"], {}, instance);
      await expect.poll(() => cuisineCalls(slow).length).toBe(1);

      const started = Date.now();
      await instance.close();
      expect(Date.now() - started).toBeLessThan(2_000);
      // Metered before closing finished, so before Mongo closes.
      expect(await llmUsageCollection().findOne({ userId: user.userId })).toMatchObject({ calls: { cuisine: 1 } });
      // Stopped, which isn't the recipe's failure: it's asked about again as soon as the server is back.
      const after = await stored(recipe.id);
      expect(after).toMatchObject({ cuisineTaggedHash: null });
      expect(after).not.toHaveProperty("cuisineFailures");
    });

    it("stops a sweep waiting behind a user's tag in flight without waiting for it", async () => {
      const slow = new FakeLlmClient();
      slow.setDelay("cuisine", 20_000);
      const instance = buildApp({ llm: slow });
      await instance.ready();
      try {
        const user = await createUserSession(instance);
        await insertLegacy(user, "Pasta Night", ["pasta"], new Date("2026-01-01T00:00:00Z"));
        // A save's tag, which nothing aborts until the server closes.
        await create(user, "Taco Night", ["tortillas"], {}, instance);
        await expect.poll(() => cuisineCalls(slow).length).toBe(1);

        const tagger = instance.cuisineTagger!;
        let queued!: () => void;
        const isQueued = new Promise<void>((resolve) => (queued = resolve));
        const controller = new AbortController();
        const pass = sweepCuisines({
          tagger: {
            ...tagger,
            tag: (userId, recipeId, signal) => {
              queued();
              return tagger.tag(userId, recipeId, signal);
            },
          },
          llm: slow,
          signal: controller.signal,
        });
        await isQueued;

        const stopped = Date.now();
        controller.abort();
        expect(await pass).toMatchObject({ tagged: 0, failed: 0 });
        expect(Date.now() - stopped).toBeLessThan(2_000);
        // The sweep's recipe was never asked about.
        expect(cuisineCalls(slow)).toHaveLength(1);
      } finally {
        await instance.close();
      }
    });
  });
});
