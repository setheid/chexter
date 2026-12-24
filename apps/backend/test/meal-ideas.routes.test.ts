import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";

import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  EXPLORATION_ITEMS,
  IDEA_BATCHES_PER_WEEK,
  IDEAS_PER_BATCH,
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
import { KrogerError } from "../src/lib/adapters/kroger";
import { FakeKrogerClient } from "../src/lib/adapters/kroger/fake";
import type { LlmRequest } from "../src/lib/adapters/llm";
import { FakeLlmClient } from "../src/lib/adapters/llm/fake";
import { FAKE_RESPONDERS } from "../src/lib/adapters/llm/fake-responders";
import { fakeIdeas } from "../src/lib/adapters/llm/fake-ideas";
import { utcMonth } from "../src/lib/adapters/llm/usage";
import { USER_LIMITS } from "../src/lib/user-limits";
import { KEPT_MARKER, type KeptIdea } from "../src/modules/meal-ideas/prompts";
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
  // The same clock for both: recipe-deals marks a batch's ideas only until it expires.
  app = await startTestServer({
    llm,
    kroger,
    mealIdeas: { now: () => clock },
    recipeDeals: { timeLimitMs: 30_000, now: () => clock },
  });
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
    delete: (url: string) => instance.inject({ method: "DELETE", url, headers: originHeaders, cookies, remoteAddress }),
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

/** A ready batch of ideas saved as the writer would, each line bought by the pound; it expires a week from now. */
async function insertReadyBatch(
  userId: ObjectId,
  ideas: { title: string; lines: string[]; anchors?: string[] }[],
): Promise<ObjectId> {
  const _id = new ObjectId();
  const createdAt = new Date();
  await mealIdeaBatchesCollection().insertOne({
    _id,
    userId,
    status: "ready",
    createdAt,
    expiresAt: new Date(createdAt.getTime() + 7 * 24 * 60 * 60 * 1000),
    promptVersion: "test",
    saleContext: "sales",
    explorationItems: [],
    ideas: ideas.map(({ title, lines, anchors = [] }) => ({
      ...draft({
        title,
        ingredients: lines.map((name) => ({ name, quantity: "1", storeQuantity: "1 lb", bulk: false })),
      }),
      id: randomUUID(),
      anchors,
      checks: [],
      feedback: null,
      savedRecipeId: null,
    })),
    failure: null,
    costMicros: 0,
  });
  return _id;
}

/** The fake catalog, with some terms' searches finding nothing (`none`) or failing (`fail`). */
class ShapedKroger extends FakeKrogerClient {
  private readonly shape: (term: string) => "none" | "fail" | null;

  constructor(shape: (term: string) => "none" | "fail" | null) {
    super();
    this.shape = shape;
  }

  override async searchProducts(query: { term: string; locationId: string; limit?: number }, signal?: AbortSignal) {
    const products = await super.searchProducts(query, signal);
    const shaped = this.shape(query.term);
    if (shaped === "fail") throw new KrogerError("unavailable");
    return shaped === "none" ? [] : products;
  }

  searched(): string[] {
    return this.calls.flatMap((call) => (call.method === "searchProducts" ? [call.term] : []));
  }
}

const BEEF = [{ name: "ground beef", quantity: "1 lb", storeQuantity: "1 lb", bulk: false }];
const TOFU = [{ name: "tofu", quantity: "1 block", storeQuantity: "1 lb", bulk: false }];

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
    const first = await suggest(alice);

    llm.respond("ideas", () => ({ ideas: [draft({ title: "Chicken Thighs Two" })] }));
    llm.respond("ideasRevision", () => ({ ideas: [draft({ title: "Chicken Thighs Two" })] }));
    const repeat = await suggest(alice);
    expect(ideaCalls("ideasRevision")).toHaveLength(2);
    const revision = promptOf(ideaCalls("ideasRevision")[0].request);
    expect(revision).toContain('too close to \\"Chicken Thighs One\\"');
    // The repeat failed, so the first batch stays on screen with why.
    expect(repeat.batch).toMatchObject({ id: first.batch!.id, status: "ready" });
    expect(repeat.lastFailure).toBe(IDEAS_FAILED_MESSAGE);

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
      // The revision sees what passed, so it can tell what the fix must differ from.
      const text = promptOf(request);
      const kept = JSON.parse(text.slice(text.indexOf(KEPT_MARKER) + KEPT_MARKER.length)) as KeptIdea[];
      expect(kept.map(({ title, cuisine }) => [title, cuisine])).toEqual([
        ["Thighs A", "american"],
        ["Tofu", "american"],
      ]);
      expect(kept[0].mainIngredients).toEqual(["chicken thigh"]);
      // Fix the repeat as the model would: another cuisine.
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

describe("the batch's kinds", () => {
  it("sends a third close draft back to be the new idea", async () => {
    llm.respond("ideas", () => ({
      ideas: [
        draft({ title: "Thighs A" }),
        draft({ title: "Beef B", ingredients: BEEF }),
        draft({ title: "Tofu C", cuisine: "thai", ingredients: TOFU }),
      ],
    }));
    llm.respond("ideasRevision", (request) => {
      expect(promptOf(request)).toContain("make this the new idea");
      return { ideas: [draft({ title: "Tofu C", cuisine: "thai", kind: "new", ingredients: TOFU })] };
    });
    const { batch } = await suggest(alice);
    expect(batch!.ideas.map((idea) => [idea.title, idea.kind])).toEqual([
      ["Thighs A", "close"],
      ["Beef B", "close"],
      ["Tofu C", "new"],
    ]);
    const stored = await mealIdeaBatchesCollection().findOne({ userId: alice.userId });
    expect(stored!.ideas[2].checks).toEqual([{ round: 1, reasons: [expect.any(String)], codes: ["kinds"] }]);
  });

  it("sends a second new draft back to be close to home", async () => {
    llm.respond("ideas", () => ({
      ideas: [
        draft({ title: "Thighs A" }),
        draft({ title: "Beef B", kind: "new", ingredients: BEEF }),
        draft({ title: "Tofu C", kind: "new", cuisine: "thai", ingredients: TOFU }),
      ],
    }));
    llm.respond("ideasRevision", (request) => {
      expect(promptOf(request)).toContain("make this one close to home");
      return { ideas: [draft({ title: "Tofu C", cuisine: "thai", ingredients: TOFU })] };
    });
    const { batch } = await suggest(alice);
    expect(batch!.ideas.map((idea) => [idea.title, idea.kind])).toEqual([
      ["Thighs A", "close"],
      ["Tofu C", "close"],
      ["Beef B", "new"],
    ]);
  });

  it("sends back a revision that changes a draft's kind", async () => {
    llm.respond("ideas", () => ({
      ideas: [
        draft({
          title: "Thighs A",
          ingredients: [{ name: "chicken thighs", quantity: "1", storeQuantity: "some", bulk: false }],
        }),
        draft({ title: "Beef B", ingredients: BEEF }),
        draft({ title: "Tofu C", kind: "new", cuisine: "thai", ingredients: TOFU }),
      ],
    }));
    let revisions = 0;
    llm.respond("ideasRevision", () => ({
      ideas: [draft({ title: "Thighs A", kind: revisions++ === 0 ? "new" : "close" })],
    }));
    const { batch } = await suggest(alice);
    expect(ideaCalls("ideasRevision")).toHaveLength(2);
    expect(batch!.ideas.map((idea) => [idea.title, idea.kind])).toEqual([
      ["Thighs A", "close"],
      ["Beef B", "close"],
      ["Tofu C", "new"],
    ]);
    const stored = await mealIdeaBatchesCollection().findOne({ userId: alice.userId });
    expect(stored!.ideas[0].checks.map((check) => check.codes)).toEqual([["amount"], ["kinds"]]);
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

  it("fills every batch the week allows: the fake has a cuisine for each idea", async () => {
    // A cuisine used twice in a week makes the same dish twice (the fake's all have onion), and it's dropped.
    for (let batch = 0; batch < IDEA_BATCHES_PER_WEEK; batch += 1) {
      expect((await suggest(alice)).batch!.ideas).toHaveLength(IDEAS_PER_BATCH);
    }
    expect(ideaCalls("ideasRevision")).toHaveLength(0);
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

  it("keeps the earlier ready batch on screen and marked when a refresh fails", async () => {
    await withStoreAndRecipes(alice);
    const first = (await suggest(alice)).batch!;
    expect((await read(alice)).lastFailure).toBeNull();

    llm.failNext({ kind: "ideas", as: "budget" });
    const after = await suggest(alice);
    expect(after.batch).toMatchObject({ id: first.id, status: "ready", refreshesLeft: 2 });
    expect(after.batch!.ideas.map((idea) => idea.id)).toEqual(first.ideas.map((idea) => idea.id));
    expect(after.lastFailure).toMatch(/^This month's meal ideas are used up\./);

    const deals = (await as(alice).get("/api/recipe-deals")).json<RecipeDealsResponse>();
    expect(deals.ideas.map((idea) => idea.recipeId)).toContain(thighsIdea(first).id);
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

  it("answers each idea's main ingredients, and takes each as an ingredient trait", async () => {
    const batch = await batchWithIdeas();
    const idea = thighsIdea(batch);
    // Bulk lines aren't offered; each item is named as its first line.
    expect(idea.mainIngredients).toContainEqual({ itemKey: "chicken thigh", name: "chicken thighs" });
    expect(idea.mainIngredients.map((each) => each.itemKey)).not.toContain("olive oil");
    for (const { itemKey } of idea.mainIngredients) {
      const response = await send(alice, batch, idea, { kind: "notForMe", reason: "ingredient", trait: itemKey });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json<{ idea: MealIdea }>().idea.mainIngredients).toEqual(idea.mainIngredients);
    }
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

  it("adds a never over a stored value that isn't a list, and counts only readable entries toward the cap", async () => {
    const batch = await batchWithIdeas();
    const idea = thighsIdea(batch);
    const never = { kind: "notForMe", reason: "ingredient", trait: "chicken thigh", never: true };
    const entry = { kind: "ingredient", key: "chicken thigh" };

    await profilesCollection().updateOne({ userId: alice.userId }, { $set: { neverSuggest: "oops" as never } });
    const replaced = await send(alice, batch, idea, never);
    expect(replaced.statusCode, replaced.body).toBe(200);
    expect((await profilesCollection().findOne({ userId: alice.userId }))!.neverSuggest).toEqual([entry]);

    const readable = Array.from({ length: 199 }, (_, index) => ({ kind: "ingredient", key: `item ${index}` }));
    await profilesCollection().updateOne(
      { userId: alice.userId },
      { $set: { neverSuggest: [...readable, { kind: "flavor", key: "x" }, "nope"] as never } },
    );
    const added = await send(alice, batch, idea, never);
    expect(added.statusCode, added.body).toBe(200);
    const stored = (await profilesCollection().findOne({ userId: alice.userId }))!.neverSuggest!;
    expect(stored).toHaveLength(202);
    expect(stored.at(-1)).toEqual(entry);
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

  it("keeps the idea's cuisine as the model's tag, and a changed one as the user's", async () => {
    const { batch } = await suggest(alice);
    const [kept, changed] = batch!.ideas;
    const keep = await as(alice).post("/api/recipes", {
      name: kept.title,
      servings: kept.servings,
      instructions: kept.steps,
      ingredients: kept.ingredients,
      slot: "dinner",
      cuisine: kept.cuisine,
      fromIdea: { batchId: batch!.id, ideaId: kept.id },
    });
    expect(keep.statusCode, keep.body).toBe(201);
    expect(keep.json()).toMatchObject({ cuisine: kept.cuisine, cuisineSource: "model" });
    const stored = await recipesCollection().findOne({ _id: new ObjectId(keep.json<{ id: string }>().id) });
    // Tagged for this version, so the tagger doesn't ask the model again.
    expect(stored!.cuisineTaggedHash).toBe(stored!.cuisineInputHash);

    const other = changed.cuisine === "french" ? "greek" : "french";
    const change = await as(alice).post("/api/recipes", {
      name: changed.title,
      servings: changed.servings,
      instructions: changed.steps,
      ingredients: changed.ingredients,
      slot: "dinner",
      cuisine: other,
      fromIdea: { batchId: batch!.id, ideaId: changed.id },
    });
    expect(change.json()).toMatchObject({ cuisine: other, cuisineSource: "user" });
  });

  it("asks the model again about an idea edited before saving, its cuisine left as it was", async () => {
    const { batch } = await suggest(alice);
    const idea = batch!.ideas[0];
    const saved = await as(alice).post("/api/recipes", {
      name: `${idea.title} with a twist`,
      servings: idea.servings,
      instructions: idea.steps,
      ingredients: idea.ingredients,
      slot: "dinner",
      cuisine: idea.cuisine,
      fromIdea: { batchId: batch!.id, ideaId: idea.id },
    });
    expect(saved.statusCode, saved.body).toBe(201);
    expect(saved.json()).toMatchObject({ cuisine: idea.cuisine, cuisineSource: "model" });
    const stored = await recipesCollection().findOne({ _id: new ObjectId(saved.json<{ id: string }>().id) });
    // The tag is the idea's, not this version's: the tagger checks it.
    expect(stored!.cuisineTaggedHash).not.toBe(stored!.cuisineInputHash);
  });

  it("keeps the first of two saves, and forgets a saved recipe once it's deleted", async () => {
    const { batch } = await suggest(alice);
    const idea = batch!.ideas[1];
    const first = (await saveFrom(alice, batch!.id, idea)).json<{ id: string }>().id;
    const second = await saveFrom(alice, batch!.id, idea);
    expect(second.statusCode, second.body).toBe(201);
    expect((await read(alice)).batch!.ideas[1].savedRecipeId).toBe(first);

    expect((await as(alice).delete(`/api/recipes/${first}`)).statusCode).toBe(204);
    expect((await read(alice)).batch!.ideas[1].savedRecipeId).toBeNull();
    // The next batch's prompt doesn't say it was saved.
    await suggest(alice);
    expect(promptOf(ideaCalls()[1].request)).not.toContain("Saved as a recipe");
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

  it("searches the ideas' items after the recipes', marks a recipe by its own searches only, and says partial for those", async () => {
    // "chicken" finds nothing; the idea's "chicken thigh" finds thighs on sale. "zucchini", the idea's other item,
    // fails to search.
    const shaped = new ShapedKroger((term) => (term === "chicken" ? "none" : term === "zucchini" ? "fail" : null));
    // Its own model client: closing the app closes it.
    const instance = buildApp({ llm: new FakeLlmClient(), kroger: shaped, recipeDeals: { timeLimitMs: 30_000 } });
    await instance.ready();
    try {
      const user = await createUserSession(instance);
      await setKrogerLocationId(user.userId, NEW_YORK.locationId);
      // More items than a run searches at once, so a run that didn't wait would start among them.
      const recipeLines = ["chicken", "ground beef", "pork chops", "salmon", "shrimp", "spaghetti", "broccoli"];
      await saveRecipe(user, "Everything", recipeLines, instance);
      await insertReadyBatch(user.userId, [
        { title: "Thighs", lines: ["chicken thighs", "zucchini"], anchors: ["chicken thigh"] },
      ]);
      const response = await as(user, instance).get("/api/recipe-deals");
      expect(response.statusCode, response.body).toBe(200);
      const deals = response.json<RecipeDealsResponse>();

      expect(deals.ideas[0]?.onSale).toEqual(
        expect.arrayContaining([{ ingredientId: "0", itemKey: "chicken thigh" }]) as unknown[],
      );
      expect(deals.recipes.flatMap((recipe) => recipe.onSale.map((line) => line.itemKey))).not.toContain("chicken");
      expect(deals).toMatchObject({ partial: false, termsSkipped: 0 });

      const searched = shaped.searched();
      const ideaTerms = ["chicken thigh", "zucchini"];
      const lastRecipeSearch = Math.max(
        ...searched.flatMap((term, index) => (ideaTerms.includes(term) ? [] : [index])),
      );
      expect(searched.length).toBeGreaterThan(5);
      for (const term of ideaTerms) expect(searched.indexOf(term)).toBeGreaterThan(lastRecipeSearch);
    } finally {
      await instance.close();
    }
  });

  it("searches an idea's anchor even when the ideas have more items than are searched", async () => {
    await setKrogerLocationId(alice.userId, NEW_YORK.locationId);
    const letters = "abcdefghijklmnopqrstuvwxyz";
    const common = Array.from(
      { length: 41 },
      (_, index) => `pantry ${letters[Math.floor(index / 26)]}${letters[index % 26]}`,
    );
    // Every common item is in two ideas; the anchor is in one, and sorts last.
    await insertReadyBatch(alice.userId, [
      { title: "One", lines: common.slice(0, 40) },
      { title: "Two", lines: common.slice(1, 41) },
      { title: "Three", lines: ["zucchini", common[0]], anchors: ["zucchini"] },
    ]);
    expect((await as(alice).get("/api/recipe-deals")).statusCode).toBe(200);
    const searched = kroger.calls.flatMap((call) => (call.method === "searchProducts" ? [call.term] : []));
    expect(searched).toContain("zucchini");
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

  it("keeps a failed call's cost on its batch", async () => {
    llm.failNext({ kind: "ideas", as: "invalid" });
    const { batch } = await suggest(alice);
    expect(batch).toMatchObject({ status: "failed" });
    const stored = await mealIdeaBatchesCollection().findOne({ userId: alice.userId });
    expect(stored!.costMicros).toBeGreaterThan(0);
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
