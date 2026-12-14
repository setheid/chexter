import { Writable } from "node:stream";

import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  EXPLORATION_ITEMS,
  IDEA_BATCHES_PER_WEEK,
  type IdeaDraft,
  type MealIdea,
  type MealIdeaBatch,
  type MealIdeasResponse,
} from "@todo-app/shared/meal-ideas";
import { groceryItemKey } from "@todo-app/shared";
import type { Profile } from "@todo-app/shared/profile";
import type { RecipeDealsResponse } from "@todo-app/shared/recipe-deals";

import { buildApp, type BuildAppOptions } from "../src/app";
import {
  llmUsageCollection,
  mealIdeaBatchesCollection,
  profilesCollection,
  recipesCollection,
} from "../src/db/collections";
import { FAKE_PRODUCTS, FAKE_STORES } from "../src/lib/adapters/kroger/fake-catalog";
import { FakeKrogerClient } from "../src/lib/adapters/kroger/fake";
import type { LlmRequest } from "../src/lib/adapters/llm";
import { FakeLlmClient } from "../src/lib/adapters/llm/fake";
import { FAKE_RESPONDERS } from "../src/lib/adapters/llm/fake-responders";
import { fakeIdeas } from "../src/lib/adapters/llm/fake-ideas";
import { utcMonth } from "../src/lib/adapters/llm/usage";
import { USER_LIMITS } from "../src/lib/user-limits";
import { MEAL_IDEAS_HOURLY_LIMIT } from "../src/modules/meal-ideas/routes";
import { IDEAS_FAILED_MESSAGE, IDEAS_WEEK_SPENT_MESSAGE, WRITING_STALE_MS } from "../src/modules/meal-ideas/service";
import { setKrogerLocationId } from "../src/modules/profile/service";
import {
  createUserSession,
  originHeaders,
  resetDb,
  startTestServer,
  stopTestServer,
  type TestUserSession,
} from "./helpers/server";

/**
 * Meal ideas (Phase 6 T6) on the fake model and the fake Kroger catalog:
 * writing a batch, the week's allowance, checking and revising drafts,
 * feedback, saving an idea as a recipe, and recipe-deals' marks for ideas.
 */

const URL = "/api/meal-ideas";
const NEW_YORK = FAKE_STORES.find((store) => store.timezone === "America/New_York")!;

/** A Wednesday, mid-week: the week's Monday is 2026-12-14. */
const WEDNESDAY = new Date("2026-12-16T15:00:00.000Z");
const NEXT_MONDAY = new Date("2026-12-21T00:00:00.000Z");

let app: FastifyInstance;
let llm: FakeLlmClient;
let kroger: FakeKrogerClient;
let clock: Date;
let alice: TestUserSession;
let bob: TestUserSession;
let ipCounter = 0;

beforeAll(async () => {
  llm = new FakeLlmClient();
  kroger = new FakeKrogerClient();
  // A generous time limit for the sale checks, so a slow machine still finds every sale the fake has.
  app = await startTestServer({ llm, kroger, mealIdeas: { now: () => clock }, recipeDeals: { timeLimitMs: 30_000 } });
});

afterAll(async () => {
  await stopTestServer();
});

beforeEach(async () => {
  await resetDb();
  clock = WEDNESDAY;
  llm.calls.length = 0;
  kroger.calls.length = 0;
  llm.respond("ideas", (request) => fakeIdeas(request));
  llm.respond("ideasRevision", FAKE_RESPONDERS.ideasRevision!);
  alice = await createUserSession(app);
  bob = await createUserSession(app);
});

function as(user: TestUserSession, instance: FastifyInstance = app) {
  const { cookies } = user;
  // Each request from its own address, so the API-wide limit never meets these tests.
  const remoteAddress = `10.60.${Math.floor(++ipCounter / 250) % 250}.${(ipCounter % 250) + 1}`;
  return {
    get: (url: string) => instance.inject({ method: "GET", url, cookies, remoteAddress }),
    post: (url: string, payload: Record<string, unknown> = {}) =>
      instance.inject({ method: "POST", url, headers: originHeaders, cookies, payload, remoteAddress }),
    patch: (url: string, payload: Record<string, unknown>) =>
      instance.inject({ method: "PATCH", url, headers: originHeaders, cookies, payload, remoteAddress }),
  };
}

async function saveRecipe(user: TestUserSession, name: string, ingredients: string[], instance = app) {
  const response = await as(user, instance).post("/api/recipes", {
    name,
    servings: 4,
    instructions: ["Cook"],
    ingredients: ingredients.map((ingredient) => ({ name: ingredient, quantity: "1", storeQuantity: "1 lb" })),
  });
  expect(response.statusCode, response.body).toBe(201);
  return response.json<{ id: string }>();
}

/** Asks for a batch, waits for it to be written, and answers it as GET does. */
async function suggest(user: TestUserSession, instance = app): Promise<MealIdeasResponse> {
  const asked = await as(user, instance).post(URL);
  expect(asked.statusCode, asked.body).toBe(202);
  expect(asked.json<{ batch: MealIdeaBatch }>().batch.status).toBe("writing");
  await instance.mealIdeas!.idle();
  return read(user, instance);
}

async function read(user: TestUserSession, instance = app): Promise<MealIdeasResponse> {
  const response = await as(user, instance).get(URL);
  expect(response.statusCode, response.body).toBe(200);
  return response.json<MealIdeasResponse>();
}

function ideaCalls(kind: "ideas" | "ideasRevision" = "ideas") {
  return llm.calls.filter((call) => call.kind === kind);
}

function promptOf(request: LlmRequest<unknown>): string {
  return request.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
}

async function spendBudget(userId: ObjectId | null, costMicros = 3_000_000) {
  const now = new Date();
  await llmUsageCollection().updateOne(
    { month: utcMonth(now), userId },
    {
      $inc: { costMicros },
      $setOnInsert: { calls: {}, inputTokens: 0, outputTokens: 0, createdAt: now },
      $set: { updatedAt: now },
    },
    { upsert: true },
  );
}

/** The batch's idea built on chicken thighs. */
function thighsIdea(batch: MealIdeaBatch): MealIdea {
  const idea = batch.ideas.find((each) => each.anchors.includes("chicken thigh"));
  if (!idea) throw new Error("No idea on chicken thighs");
  return idea;
}

/** The exploration items the fake has on sale, which `withStoreAndRecipes` leaves for the week. */
const ON_SALE_EXPLORATION = ["ground turkey", "salmon", "shrimp", "tofu"];

/**
 * A user with a store and recipes built on items the fake has on sale:
 * chicken thighs, onions, spaghetti. Every other exploration item is in a
 * recipe as a bulk line (no recipe term, but not new to the user), so the
 * week's exploration items are those on sale, whatever the user's id seeds.
 */
async function withStoreAndRecipes(user: TestUserSession, instance = app) {
  await setKrogerLocationId(user.userId, NEW_YORK.locationId);
  await saveRecipe(user, "Thighs and Onions", ["chicken thighs", "yellow onion"], instance);
  await saveRecipe(user, "Spaghetti Night", ["spaghetti", "yellow onion"], instance);
  const pinned = await as(user, instance).post("/api/recipes", {
    name: "Pantry",
    servings: 1,
    instructions: [],
    ingredients: EXPLORATION_ITEMS.filter((item) => !ON_SALE_EXPLORATION.includes(item)).map((item) => ({
      name: item,
      quantity: "1",
      storeQuantity: "1",
      bulk: true,
    })),
  });
  expect(pinned.statusCode, pinned.body).toBe(201);
}

function draft(overrides: Partial<IdeaDraft> = {}): IdeaDraft {
  return {
    title: "Weeknight Chicken Thighs",
    description: "Thighs, roasted.",
    cuisine: "american",
    kind: "close",
    totalMinutes: 30,
    servings: 4,
    ingredients: [{ name: "chicken thighs", quantity: "1.5 lbs", storeQuantity: "1.5 lbs", bulk: false }],
    steps: ["Roast."],
    anchors: [],
    why: "You buy thighs",
    ...overrides,
  };
}

describe("writing a batch", () => {
  it("writes two close ideas on the user's items on sale and one new on an exploration item on sale", async () => {
    await withStoreAndRecipes(alice);
    const { batch, budget } = await suggest(alice);

    expect(budget).toEqual({ exhausted: false, resetsOn: null });
    expect(batch).toMatchObject({ status: "ready", saleContext: "sales", failure: null });
    expect(batch!.ideas.map((idea) => idea.kind)).toEqual(["close", "close", "new"]);
    const [first, second, fresh] = batch!.ideas;
    const thighs = thighsIdea(batch!);
    expect(thighs.title).toMatch(/^Example Chicken Thigh /);
    expect(thighs.ingredients[0]).toMatchObject({ name: "chicken thighs", storeQuantity: "1.5 lbs" });
    expect(thighs.anchors).toEqual(["chicken thigh"]);
    expect([first, second].map((idea) => idea.anchors.length)).toEqual([1, 1]);
    // The new idea is built on an exploration item the fake has on sale.
    expect(fresh.anchors).toHaveLength(1);
    expect(ON_SALE_EXPLORATION).toContain(fresh.anchors[0]);
    expect(first).toMatchObject({ feedback: null, savedRecipeId: null, familiarity: { bought: 0 } });

    const stored = await mealIdeaBatchesCollection().findOne({ userId: alice.userId });
    expect(stored).toMatchObject({
      status: "ready",
      promptVersion: expect.any(String) as string,
      costMicros: expect.any(Number) as number,
    });
    expect(stored!.explorationItems.length).toBeGreaterThan(0);
    expect(stored!.expiresAt.getTime() - stored!.createdAt.getTime()).toBe(7 * 24 * 60 * 60 * 1000);
  });

  it("leaves never-suggest ingredients out of the week's new items", async () => {
    await withStoreAndRecipes(alice);
    await profilesCollection().updateOne(
      { userId: alice.userId },
      { $set: { neverSuggest: ["ground turkey", "salmon", "shrimp"].map((key) => ({ kind: "ingredient", key })) } },
    );
    const { batch } = await suggest(alice);
    expect(batch!.ideas.find((idea) => idea.kind === "new")!.anchors).toEqual(["tofu"]);
    const searched = kroger.calls.flatMap((call) => (call.method === "searchProducts" ? [call.term] : []));
    expect(searched).not.toContain("salmon");
  });

  it("lets a product rule decide which sales count: only a gluten-free pasta's sale anchors an idea", async () => {
    await setKrogerLocationId(alice.userId, NEW_YORK.locationId);
    // Plain penne is on sale; the gluten-free one isn't.
    await saveRecipe(alice, "Penne Bake", ["penne"]);
    const rule = await as(alice).patch("/api/profile", {
      productTypeRules: [{ productTypeKey: "pasta", require: ["glutenFree"] }],
    });
    expect(rule.statusCode, rule.body).toBe(200);

    const { batch } = await suggest(alice);
    expect(batch!.ideas.flatMap((idea) => idea.anchors)).not.toContain("penne");
    expect(promptOf(ideaCalls()[0].request)).toContain("Pasta: always gluten-free");
  });

  it("writes three ideas without anchors when no store is chosen", async () => {
    await saveRecipe(alice, "Thighs", ["chicken thighs"]);
    const { batch } = await suggest(alice);
    expect(batch).toMatchObject({ status: "ready", saleContext: "noStore" });
    expect(batch!.ideas).toHaveLength(3);
    expect(batch!.ideas.flatMap((idea) => idea.anchors)).toEqual([]);
    expect(kroger.calls.filter((call) => call.method === "searchProducts")).toHaveLength(0);
  });

  it.each<[string, BuildAppOptions]>([
    ["Kroger is off", { kroger: null }],
    ["IDEAS_SALE_CONTEXT is off", { mealIdeas: { saleContext: false, now: () => clock } }],
  ])("writes ideas without sales when %s", async (_name, options) => {
    // A model client of its own: closing an app closes its client.
    const ownLlm = new FakeLlmClient();
    const other = buildApp({ llm: ownLlm, kroger, ...options });
    await other.ready();
    try {
      const user = await createUserSession(other);
      await setKrogerLocationId(user.userId, NEW_YORK.locationId);
      await saveRecipe(user, "Thighs", ["chicken thighs"], other);
      kroger.calls.length = 0;
      const { batch } = await suggest(user, other);
      expect(batch).toMatchObject({ status: "ready", saleContext: "off" });
      expect(batch!.ideas.flatMap((idea) => idea.anchors)).toEqual([]);
      expect(kroger.calls.filter((call) => call.method === "searchProducts")).toHaveLength(0);
      expect(promptOf(ownLlm.calls.at(-1)!.request)).toContain('"sales": null');
    } finally {
      await other.close();
    }
  });

  it("is a 404 while the model is off", async () => {
    const off = buildApp({ llm: null, kroger });
    await off.ready();
    try {
      const user = await createUserSession(off);
      expect((await as(user, off).get(URL)).statusCode).toBe(404);
      expect((await as(user, off).post(URL)).statusCode).toBe(404);
    } finally {
      await off.close();
    }
  });

  it("answers no batch before the first, and an expired batch as none", async () => {
    expect((await read(alice)).batch).toBeNull();
    await suggest(alice);
    clock = new Date(WEDNESDAY.getTime() + 7 * 24 * 60 * 60 * 1000);
    expect((await read(alice)).batch).toBeNull();
  });

  it("refuses a request without a session", async () => {
    expect((await app.inject({ method: "GET", url: URL })).statusCode).toBe(401);
    expect((await app.inject({ method: "POST", url: URL, headers: originHeaders, payload: {} })).statusCode).toBe(401);
  });
});

describe("the prompt", () => {
  it("names sale items in our words, and nothing of Kroger's", async () => {
    await withStoreAndRecipes(alice);
    await suggest(alice);
    const prompt = promptOf(ideaCalls()[0].request);

    expect(prompt).toContain("chicken thigh");
    expect(prompt).toContain('"yours"');
    for (const product of FAKE_PRODUCTS) {
      expect(prompt).not.toContain(product.description);
      expect(prompt).not.toContain(product.upc);
      if (product.brand) expect(prompt).not.toContain(product.brand);
      expect(prompt).not.toContain(product.regular.toFixed(2));
    }
    expect(prompt).not.toContain(NEW_YORK.name);
    expect(prompt).not.toContain(NEW_YORK.locationId);
    expect(prompt).not.toContain("Kroger");
  });

  it("has the never-suggest list, the rules in words, and this week's earlier titles", async () => {
    await withStoreAndRecipes(alice);
    const first = await suggest(alice);
    const idea = thighsIdea(first.batch!);
    const passed = await as(alice).post(`${URL}/${first.batch!.id}/ideas/${idea.id}/feedback`, {
      kind: "notForMe",
      reason: "ingredient",
      trait: "onion",
      never: true,
    });
    expect(passed.statusCode, passed.body).toBe(200);

    await suggest(alice);
    const prompt = promptOf(ideaCalls()[1].request);
    expect(prompt).toContain('"neverSuggest": [\n  "onion"');
    expect(prompt).toContain(idea.title);
    expect(prompt).toContain("Not for me: the onion");
    expect(prompt).toContain('"usedThisWeek"');
  });
});

describe("checking drafts", () => {
  it("revises a draft with a bad amount once, and keeps it", async () => {
    await withStoreAndRecipes(alice);
    llm.respond("ideas", (request) => fakeIdeas(request, { badAmount: true }));
    const { batch } = await suggest(alice);

    expect(ideaCalls("ideasRevision")).toHaveLength(1);
    expect(batch!.ideas).toHaveLength(3);
    expect(batch!.ideas[0].ingredients[0].storeQuantity).toBe("1 lb");
    const stored = await mealIdeaBatchesCollection().findOne({ userId: alice.userId });
    const revised = stored!.ideas.find((idea) => idea.checks.length > 0)!;
    expect(revised.checks).toEqual([
      { round: 1, reasons: [expect.stringContaining("'some' isn't an amount to buy") as string], codes: ["amount"] },
    ]);
  });

  it("drops a draft that fails twice, and keeps the rest", async () => {
    await withStoreAndRecipes(alice);
    llm.respond("ideas", (request) => fakeIdeas(request, { badAmount: true }));
    llm.respond("ideasRevision", () => ({
      ideas: [
        draft({ title: "Still Bad", ingredients: [{ name: "x", quantity: "1", storeQuantity: "some", bulk: false }] }),
      ],
    }));
    const { batch } = await suggest(alice);
    expect(ideaCalls("ideasRevision")).toHaveLength(2);
    expect(batch!.ideas).toHaveLength(2);
    expect(batch!.ideas.map((idea) => idea.title)).not.toContain("Still Bad");
  });

  it("fails a batch with no draft passing", async () => {
    llm.respond("ideas", () => ({ ideas: [draft({ totalMinutes: 200 })] }));
    llm.respond("ideasRevision", () => ({ ideas: [draft({ totalMinutes: 200 })] }));
    await as(alice).patch("/api/profile", { weeknightTimeBudgetMinutes: 30 });
    const { batch } = await suggest(alice);
    expect(batch).toMatchObject({ status: "failed", failure: IDEAS_FAILED_MESSAGE, ideas: [] });
  });

  it("revises a dish repeated from earlier in the week under a new title, and allows it again next week", async () => {
    await saveRecipe(alice, "Thighs", ["chicken thighs"]);
    llm.respond("ideas", () => ({ ideas: [draft({ title: "Chicken Thighs One" })] }));
    await suggest(alice);

    llm.respond("ideas", () => ({ ideas: [draft({ title: "Chicken Thighs Two" })] }));
    llm.respond("ideasRevision", () => ({ ideas: [draft({ title: "Chicken Thighs Two" })] }));
    const repeat = await suggest(alice);
    expect(ideaCalls("ideasRevision")).toHaveLength(2);
    const revision = promptOf(ideaCalls("ideasRevision")[0].request);
    expect(revision).toContain('too close to \\"Chicken Thighs One\\"');
    expect(repeat.batch).toMatchObject({ status: "failed" });

    clock = NEXT_MONDAY;
    const nextWeek = await suggest(alice);
    expect(nextWeek.batch!.ideas.map((idea) => idea.title)).toEqual(["Chicken Thighs Two"]);
  });

  it("keeps two ideas in one batch from being the same dish", async () => {
    llm.respond("ideas", () => ({
      ideas: [
        draft({ title: "Thighs A" }),
        draft({ title: "Thighs B" }),
        draft({
          title: "Tofu",
          kind: "new",
          ingredients: [{ name: "tofu", quantity: "1", storeQuantity: "1 lb", bulk: false }],
        }),
      ],
    }));
    llm.respond("ideasRevision", (request) => {
      // Fix the repeat as the model would: another cuisine.
      expect(promptOf(request)).toContain("Thighs A");
      return { ideas: [draft({ title: "Thighs B", cuisine: "thai" })] };
    });
    const { batch } = await suggest(alice);
    expect(batch!.ideas.map((idea) => [idea.title, idea.cuisine])).toEqual([
      ["Thighs A", "american"],
      ["Thighs B", "thai"],
      ["Tofu", "american"],
    ]);
  });
});

describe("the week's allowance", () => {
  it(`allows ${IDEA_BATCHES_PER_WEEK} batches a week, then refuses until Monday 00:00 UTC`, async () => {
    const first = await suggest(alice);
    expect(first.batch).toMatchObject({ refreshesLeft: 2, nextAllowedAt: null });
    expect((await suggest(alice)).batch).toMatchObject({ refreshesLeft: 1, nextAllowedAt: null });
    const third = await suggest(alice);
    expect(third.batch).toMatchObject({ refreshesLeft: 0, nextAllowedAt: NEXT_MONDAY.toISOString() });

    const refused = await as(alice).post(URL);
    expect(refused.statusCode).toBe(429);
    expect(refused.json<{ message: string }>().message).toBe(IDEAS_WEEK_SPENT_MESSAGE);
    expect(Number(refused.headers["retry-after"])).toBe((NEXT_MONDAY.getTime() - WEDNESDAY.getTime()) / 1000);
    expect(ideaCalls()).toHaveLength(3);

    // Bob's week is his own.
    expect((await as(bob).post(URL)).statusCode).toBe(202);
    await app.mealIdeas!.idle();

    // Sunday evening in the US is Monday in UTC: the allowance is back, and the batch written before stays.
    clock = NEXT_MONDAY;
    const reset = await read(alice);
    expect(reset.batch).toMatchObject({ id: third.batch!.id, refreshesLeft: 3, nextAllowedAt: null });
    expect((await suggest(alice)).batch).toMatchObject({ refreshesLeft: 2 });
  });

  it("doesn't count a failed batch, or a stale one still marked writing", async () => {
    llm.failNext({ kind: "ideas", as: "unavailable" });
    const failed = await suggest(alice);
    expect(failed.batch).toMatchObject({ status: "failed", failure: IDEAS_FAILED_MESSAGE, refreshesLeft: 3 });

    await mealIdeaBatchesCollection().insertOne({
      _id: new ObjectId(),
      userId: alice.userId,
      status: "writing",
      createdAt: new Date(WEDNESDAY.getTime() - WRITING_STALE_MS),
      expiresAt: new Date(WEDNESDAY.getTime() + 6 * 24 * 60 * 60 * 1000),
      promptVersion: "test",
      saleContext: "off",
      explorationItems: [],
      ideas: [],
      failure: null,
      costMicros: 0,
    });
    // The stale batch is the newest, and reads as failed.
    clock = new Date(WEDNESDAY.getTime() + 1);
    expect((await read(alice)).batch).toMatchObject({ status: "failed", refreshesLeft: 3 });
    expect((await suggest(alice)).batch).toMatchObject({ status: "ready", refreshesLeft: 2 });
  });

  it("refuses a second batch while one is being written, and not another user's", async () => {
    const release = llm.holdNext("ideas");
    expect((await as(alice).post(URL)).statusCode).toBe(202);
    await expect.poll(() => ideaCalls().length).toBe(1);

    const second = await as(alice).post(URL);
    expect(second.statusCode).toBe(409);
    expect(second.json<{ message: string }>().message).toBe("Ideas are still being written");
    expect((await read(alice)).batch).toMatchObject({ status: "writing", refreshesLeft: 2 });
    expect((await as(bob).post(URL)).statusCode).toBe(202);

    release();
    await app.mealIdeas!.idle();
    expect((await read(alice)).batch).toMatchObject({ status: "ready" });
  });

  it("refuses a user whose budget is spent, and everyone once the app's is", async () => {
    await spendBudget(alice.userId);
    const refused = await as(alice).post(URL);
    expect(refused.statusCode).toBe(429);
    expect(refused.json<{ message: string }>().message).toMatch(
      /^This month's meal ideas are used up\. They come back on \w+ 1\.$/,
    );
    expect((await read(alice)).budget).toEqual({ exhausted: true, resetsOn: expect.stringMatching(/-01$/) as string });
    expect((await as(bob).post(URL)).statusCode).toBe(202);
    await app.mealIdeas!.idle();

    await spendBudget(null, 20_000_000);
    expect((await as(bob).post(URL)).statusCode).toBe(429);
    expect(ideaCalls()).toHaveLength(1);
  });

  it("ends a batch failed with the month's message when a call finds the budget spent", async () => {
    llm.failNext({ kind: "ideas", as: "budget" });
    const { batch } = await suggest(alice);
    expect(batch!.failure).toMatch(/^This month's meal ideas are used up\./);
  });

  it(`refuses a user's request past ${MEAL_IDEAS_HOURLY_LIMIT} an hour, refused ones included`, async () => {
    const user = await createUserSession(app);
    for (let index = 0; index < MEAL_IDEAS_HOURLY_LIMIT; index++) {
      const response = await as(user).post(URL);
      expect(response.statusCode).toBe(index < IDEA_BATCHES_PER_WEEK ? 202 : 429);
      await app.mealIdeas!.idle();
    }
    const limited = await as(user).post(URL);
    expect(limited.statusCode).toBe(429);
    expect(limited.json<{ message: string }>().message).toMatch(/^Ideas can be asked for 10 times an hour/);
  });

  it("marks a batch being written failed when the server closes", async () => {
    const ownLlm = new FakeLlmClient();
    const closing = buildApp({ llm: ownLlm, kroger, mealIdeas: { now: () => clock } });
    await closing.ready();
    const user = await createUserSession(closing);
    ownLlm.holdNext("ideas");
    expect((await as(user, closing).post(URL)).statusCode).toBe(202);
    await expect.poll(() => ownLlm.calls.length).toBe(1);
    await closing.close();
    const stored = await mealIdeaBatchesCollection().findOne({ userId: user.userId });
    expect(stored).toMatchObject({ status: "failed", failure: IDEAS_FAILED_MESSAGE });
  });
});

describe("feedback", () => {
  async function batchWithIdeas(user = alice) {
    await withStoreAndRecipes(user);
    return (await suggest(user)).batch!;
  }

  function send(user: TestUserSession, batch: MealIdeaBatch, idea: MealIdea, body: Record<string, unknown>) {
    return as(user).post(`${URL}/${batch.id}/ideas/${idea.id}/feedback`, body);
  }

  it("takes each kind, keeps the latest, and undoes", async () => {
    const batch = await batchWithIdeas();
    const idea = batch.ideas[0];

    const more = await send(alice, batch, idea, { kind: "moreLikeThis" });
    expect(more.statusCode, more.body).toBe(200);
    expect(more.json<{ idea: MealIdea }>().idea.feedback).toMatchObject({ kind: "moreLikeThis", reason: null });

    const notForMe = await send(alice, batch, idea, { kind: "notForMe", reason: "cuisine", trait: idea.cuisine });
    expect(notForMe.json<{ idea: MealIdea }>().idea.feedback).toMatchObject({
      kind: "notForMe",
      reason: "cuisine",
      trait: idea.cuisine,
    });
    const tooLong = await send(alice, batch, idea, { kind: "notForMe", reason: "tooLong" });
    expect(tooLong.json<{ idea: MealIdea }>().idea.feedback).toMatchObject({ reason: "tooLong", trait: null });

    const undone = await send(alice, batch, idea, { kind: null });
    expect(undone.json<{ idea: MealIdea }>().idea.feedback).toBeNull();
    expect((await read(alice)).batch!.ideas[0].feedback).toBeNull();
  });

  it("adds a never to the profile's list, and the next batch avoids it", async () => {
    const batch = await batchWithIdeas();
    const idea = thighsIdea(batch);
    const response = await send(alice, batch, idea, {
      kind: "notForMe",
      reason: "ingredient",
      trait: "chicken thigh",
      never: true,
    });
    expect(response.statusCode, response.body).toBe(200);
    const profile = (await as(alice).get("/api/profile")).json<Profile>();
    expect(profile.neverSuggest).toEqual([{ kind: "ingredient", key: "chicken thigh" }]);
    // Twice is still once.
    await send(alice, batch, idea, { kind: "notForMe", reason: "ingredient", trait: "chicken thigh", never: true });
    expect((await as(alice).get("/api/profile")).json<Profile>().neverSuggest).toHaveLength(1);

    const next = await suggest(alice);
    expect(next.batch!.ideas.flatMap((each) => each.ingredients.map((line) => line.name))).not.toContain(
      "chicken thighs",
    );
  });

  it("refuses a trait that isn't one of the idea's", async () => {
    const batch = await batchWithIdeas();
    const idea = batch.ideas[0];
    const ingredient = await send(alice, batch, idea, { kind: "notForMe", reason: "ingredient", trait: "caviar" });
    expect(ingredient.statusCode).toBe(400);
    expect(ingredient.json()).toMatchObject({ issues: [{ path: "trait" }] });
    const cuisine = await send(alice, batch, idea, { kind: "notForMe", reason: "cuisine", trait: "french" });
    expect(cuisine.statusCode).toBe(400);
    // Olive oil is a line, but a bulk one: not a main ingredient.
    const bulk = await send(alice, batch, idea, { kind: "notForMe", reason: "ingredient", trait: "olive oil" });
    expect(bulk.statusCode).toBe(400);
    expect((await read(alice)).batch!.ideas[0].feedback).toBeNull();
  });

  it("refuses a never past the list's cap", async () => {
    const batch = await batchWithIdeas();
    await profilesCollection().updateOne(
      { userId: alice.userId },
      {
        $set: {
          neverSuggest: Array.from({ length: 200 }, (_, index) => ({ kind: "ingredient", key: `item ${index}` })),
        },
      },
    );
    const idea = thighsIdea(batch);
    const response = await send(alice, batch, idea, {
      kind: "notForMe",
      reason: "ingredient",
      trait: "chicken thigh",
      never: true,
    });
    expect(response.statusCode).toBe(409);
    expect((await read(alice)).batch!.ideas[0].feedback).toBeNull();
  });

  it("is a 404 for another user's batch, an unknown idea, or a malformed id", async () => {
    const batch = await batchWithIdeas();
    const idea = batch.ideas[0];
    expect((await send(bob, batch, idea, { kind: "moreLikeThis" })).statusCode).toBe(404);
    expect((await as(alice).post(`${URL}/${batch.id}/ideas/nope/feedback`, { kind: "moreLikeThis" })).statusCode).toBe(
      404,
    );
    expect((await as(alice).post(`${URL}/nope/ideas/${idea.id}/feedback`, { kind: "moreLikeThis" })).statusCode).toBe(
      404,
    );
    expect((await read(alice)).batch!.ideas[0].feedback).toBeNull();
  });
});

describe("saving an idea as a recipe", () => {
  async function saveFrom(user: TestUserSession, batchId: string, idea: MealIdea): Promise<LightMyRequestResponse> {
    return as(user).post("/api/recipes", {
      name: idea.title,
      servings: idea.servings,
      instructions: idea.steps,
      ingredients: idea.ingredients,
      slot: "dinner",
      fromIdea: { batchId, ideaId: idea.id },
    });
  }

  it("records which recipe the idea became", async () => {
    const { batch } = await suggest(alice);
    const idea = batch!.ideas[1];
    const saved = await saveFrom(alice, batch!.id, idea);
    expect(saved.statusCode, saved.body).toBe(201);
    expect((await read(alice)).batch!.ideas[1].savedRecipeId).toBe(saved.json<{ id: string }>().id);
  });

  it("refuses another user's batch, and an idea not in it, saving nothing", async () => {
    const { batch } = await suggest(alice);
    expect((await saveFrom(bob, batch!.id, batch!.ideas[0])).statusCode).toBe(404);
    expect((await saveFrom(alice, batch!.id, { ...batch!.ideas[0], id: "nope" })).statusCode).toBe(404);
    expect(await recipesCollection().countDocuments()).toBe(0);
  });

  it("still applies the recipe limit", async () => {
    const { batch } = await suggest(alice);
    const now = new Date();
    await recipesCollection().insertMany(
      Array.from({ length: USER_LIMITS.recipes.max }, (_, index) => ({
        _id: new ObjectId(),
        userId: alice.userId,
        name: `Recipe ${index}`,
        servings: 2,
        instructions: [],
        ingredients: [],
        slot: null,
        createdAt: now,
        updatedAt: now,
      })),
    );
    expect((await saveFrom(alice, batch!.id, batch!.ideas[0])).statusCode).toBe(409);
    expect((await read(alice)).batch!.ideas[0].savedRecipeId).toBeNull();
  });
});

describe("recipe-deals' marks for ideas", () => {
  it("marks the current batch's ideas, leaving out ideas passed on", async () => {
    await withStoreAndRecipes(alice);
    const { batch } = await suggest(alice);
    const deals = (await as(alice).get("/api/recipe-deals")).json<RecipeDealsResponse>();
    const marked = new Map(deals.ideas.map((idea) => [idea.recipeId, idea]));
    const first = thighsIdea(batch!);
    const fresh = batch!.ideas.find((idea) => idea.kind === "new");
    expect(marked.get(first.id)).toMatchObject({
      updatedAt: batch!.createdAt,
      onSale: expect.arrayContaining([{ ingredientId: "0", itemKey: "chicken thigh" }]) as unknown[],
    });
    // The new idea's exploration item isn't a recipe term: it's searched for the idea.
    expect(marked.get(fresh!.id)?.onSale[0]).toMatchObject({ ingredientId: "0", itemKey: fresh!.anchors[0] });
    expect(deals.deals[fresh!.anchors[0]]).toBeDefined();
    expect(deals.recipes.map((recipe) => recipe.recipeId)).not.toContain(first.id);

    await as(alice).post(`${URL}/${batch!.id}/ideas/${first.id}/feedback`, { kind: "notForMe", reason: "other" });
    const after = (await as(alice).get("/api/recipe-deals")).json<RecipeDealsResponse>();
    expect(after.ideas.map((idea) => idea.recipeId)).not.toContain(first.id);
  });

  it("answers no ideas with the model off", async () => {
    const off = buildApp({ llm: null, kroger });
    await off.ready();
    try {
      const user = await createUserSession(off);
      await setKrogerLocationId(user.userId, NEW_YORK.locationId);
      await saveRecipe(user, "Thighs", ["chicken thighs"], off);
      const deals = (await as(user, off).get("/api/recipe-deals")).json<RecipeDealsResponse>();
      expect(deals.ideas).toEqual([]);
    } finally {
      await off.close();
    }
  });
});

describe("what's kept and logged", () => {
  it("keeps no Kroger product id, description or price on a batch", async () => {
    await withStoreAndRecipes(alice);
    await suggest(alice);
    const stored = JSON.stringify(await mealIdeaBatchesCollection().find({}).toArray());
    for (const product of FAKE_PRODUCTS) {
      expect(stored).not.toContain(product.upc);
      // A product named as its item ("Zucchini") may be an idea's line, in the model's words.
      if (groceryItemKey(product.description) !== product.description.toLowerCase()) {
        expect(stored).not.toContain(product.description);
      }
    }
    expect(stored).not.toContain("regular");
    expect(stored).not.toContain("promo");
  });

  it("logs counts and cost, never a title, item or prompt", async () => {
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
    logLlm.respond("ideas", (request) => fakeIdeas(request, { badAmount: true }));
    const logged = buildApp({ llm: logLlm, kroger, logger: { level: "trace", stream, base: null } });
    await logged.ready();
    try {
      const user = await createUserSession(logged);
      await withStoreAndRecipes(user, logged);
      await suggest(user, logged);
      logLlm.failNext({ kind: "ideas", as: "refused" });
      await suggest(user, logged);

      const output = lines.join("\n");
      expect(output).toMatch(
        /"ideas":3,"revisions":1,"revised":1,"dropped":0,"checkFailures":\{"amount":1\},"saleContext":"sales"/,
      );
      expect(output).toContain('"llmError":"refused"');
      for (const word of [
        "Example",
        "Skillet",
        "chicken",
        "thigh",
        "onion",
        "spaghetti",
        "Thighs and Onions",
        "neverSuggest",
      ]) {
        expect(output).not.toContain(word);
      }
    } finally {
      await logged.close();
    }
  });
});
