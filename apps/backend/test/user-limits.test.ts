import { randomUUID } from "node:crypto";

import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import type { Collection, Document } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  bucketsCollection,
  itemSettingsCollection,
  mealPlansCollection,
  purchaseEventsCollection,
  recipesCollection,
  todosCollection,
} from "../src/db/collections";
import { limitReachedMessage, USER_LIMITS, type LimitedKind } from "../src/lib/user-limits";
import {
  createUserSession,
  originHeaders,
  resetDb,
  startTestServer,
  stopTestServer,
  type TestUserSession,
} from "./helpers/server";

/**
 * Per-user record limits (lib/user-limits.ts): a request that would take the
 * user past one is a 409 and writes nothing; other users and the app's own
 * writes are unaffected. Each test fills a collection to the edge directly,
 * since reaching it through the API would take thousands of requests.
 */

let app: FastifyInstance;
let alice: TestUserSession;
let bob: TestUserSession;

const WEEK_OF = "2026-06-29T00:00:00.000Z";

type Json = Record<string, unknown>;

function as(user: TestUserSession) {
  const { cookies } = user;
  return {
    post: (url: string, payload: Json) => app.inject({ method: "POST", url, headers: originHeaders, cookies, payload }),
    patch: (url: string, payload: Json) =>
      app.inject({ method: "PATCH", url, headers: originHeaders, cookies, payload }),
  };
}

/** Gives `user` `count` placeholder records; only their number matters. `fields` makes each unique where an index asks. */
async function fill(
  collection: Collection<Document>,
  user: TestUserSession,
  count: number,
  fields: (index: number) => Document = () => ({}),
): Promise<void> {
  const docs = Array.from({ length: count }, (_, index) => ({ userId: user.userId, ...fields(index) }));
  for (let start = 0; start < docs.length; start += 10_000) {
    await collection.insertMany(docs.slice(start, start + 10_000), { ordered: false });
  }
}

function asDocuments<T extends Document>(collection: Collection<T>): Collection<Document> {
  return collection as unknown as Collection<Document>;
}

function expectLimitReached(response: LightMyRequestResponse, kind: LimitedKind): void {
  expect(response.statusCode, response.body).toBe(409);
  expect(response.json()).toEqual({ message: limitReachedMessage(kind) });
}

const recipeBody = {
  name: "Soup",
  servings: 4,
  instructions: ["Simmer"],
  ingredients: [
    { name: "Carrots", quantity: "2 lb", storeQuantity: "2 lbs" },
    { name: "Onions", quantity: "1", storeQuantity: "1 bag" },
  ],
};

beforeAll(async () => {
  app = await startTestServer();
});

afterAll(async () => {
  await stopTestServer();
});

beforeEach(async () => {
  await resetDb();
  alice = await createUserSession(app);
  bob = await createUserSession(app);
});

describe("per-user record limits", () => {
  it("names the limit in the message", () => {
    expect(limitReachedMessage("todos")).toBe("An account can keep up to 50,000 tasks. Delete some to add more.");
  });

  it("refuses a bucket past the limit, for that user only", async () => {
    await fill(asDocuments(bucketsCollection()), alice, USER_LIMITS.buckets.max, (index) => ({ name: `b${index}` }));
    expectLimitReached(await as(alice).post("/api/buckets", { name: "One more", color: "#FF8800" }), "buckets");
    expect(await bucketsCollection().countDocuments({ userId: alice.userId })).toBe(USER_LIMITS.buckets.max);

    expect((await as(bob).post("/api/buckets", { name: "One more", color: "#FF8800" })).statusCode).toBe(201);
  });

  it("allows the last bucket under the limit", async () => {
    await fill(asDocuments(bucketsCollection()), alice, USER_LIMITS.buckets.max - 1, (index) => ({
      name: `b${index}`,
    }));
    expect((await as(alice).post("/api/buckets", { name: "Last", color: "#FF8800" })).statusCode).toBe(201);
    expectLimitReached(await as(alice).post("/api/buckets", { name: "Past", color: "#FF8800" }), "buckets");
  });

  it("refuses a recipe past the limit", async () => {
    await fill(asDocuments(recipesCollection()), alice, USER_LIMITS.recipes.max);
    expectLimitReached(await as(alice).post("/api/recipes", recipeBody), "recipes");
  });

  it("refuses a planned meal past the limit", async () => {
    const recipeId = (await as(alice).post("/api/recipes", recipeBody)).json<{ id: string }>().id;
    await fill(asDocuments(mealPlansCollection()), alice, USER_LIMITS.mealPlanEntries.max);
    const response = await as(alice).post("/api/meal-plans", {
      recipeId,
      weekOf: WEEK_OF,
      dayOfWeek: "monday",
      slot: "dinner",
      servingsPlanned: 4,
    });
    expectLimitReached(response, "mealPlanEntries");
  });

  it("refuses a task past the limit", async () => {
    await fill(asDocuments(todosCollection()), alice, USER_LIMITS.todos.max);
    expectLimitReached(
      await as(alice).post("/api/todos", { title: "One more", bucketId: null, dueDate: null }),
      "todos",
    );
  });

  it("refuses a shopping list that would add tasks past the limit, before writing any", async () => {
    const recipeId = (await as(alice).post("/api/recipes", recipeBody)).json<{ id: string }>().id;
    const entry = { recipeId, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 4 };
    expect((await as(alice).post("/api/meal-plans", entry)).statusCode).toBe(201);
    // Room for one task; the list has two lines.
    await fill(asDocuments(todosCollection()), alice, USER_LIMITS.todos.max - 1);

    const response = await as(alice).post("/api/meal-plans/generate-shopping-list", { weekOf: WEEK_OF });
    expectLimitReached(response, "todos");
    expect(await todosCollection().countDocuments({ userId: alice.userId, source: "mealPlan" })).toBe(0);
  });

  it("lets a shopping list update its own tasks at the limit", async () => {
    const recipeId = (await as(alice).post("/api/recipes", recipeBody)).json<{ id: string }>().id;
    const entry = { recipeId, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 4 };
    expect((await as(alice).post("/api/meal-plans", entry)).statusCode).toBe(201);
    const generate = () => as(alice).post("/api/meal-plans/generate-shopping-list", { weekOf: WEEK_OF });
    expect((await generate()).statusCode).toBe(200);
    await fill(asDocuments(todosCollection()), alice, USER_LIMITS.todos.max - 2);

    // Both lines already have their task, so regenerating adds none.
    expect((await generate()).statusCode).toBe(200);
  });

  it("refuses purchases past the limit, counting every entry of a bulk add", async () => {
    await fill(asDocuments(purchaseEventsCollection()), alice, USER_LIMITS.purchaseEvents.max - 1, (index) => ({
      occurrenceKey: `filler:${index}`,
    }));

    const bulk = await as(alice).post("/api/purchases/bulk", {
      requestId: randomUUID(),
      entries: [{ name: "Eggs" }, { name: "Milk" }],
    });
    expectLimitReached(bulk, "purchaseEvents");

    expect((await as(alice).post("/api/purchases", { name: "Eggs" })).statusCode).toBe(201);
    expectLimitReached(await as(alice).post("/api/purchases", { name: "Milk" }), "purchaseEvents");
  });

  it("refuses a new item setting past the limit, but still saves one that exists", async () => {
    expect((await as(alice).patch("/api/items", { itemKey: "milk", store: "Aldi" })).statusCode).toBe(200);
    await fill(asDocuments(itemSettingsCollection()), alice, USER_LIMITS.itemSettings.max - 1, (index) => ({
      itemKey: `filler ${index}`,
    }));

    expectLimitReached(await as(alice).patch("/api/items", { itemKey: "eggs", store: "Aldi" }), "itemSettings");
    expect((await as(alice).patch("/api/items", { itemKey: "milk", store: "Costco" })).statusCode).toBe(200);
  });
});

describe("request schemas", () => {
  it("refuses a malformed recipe id on its field", async () => {
    const response = await as(alice).post("/api/meal-plans", {
      recipeId: "not-an-id",
      weekOf: WEEK_OF,
      dayOfWeek: "monday",
      slot: "dinner",
      servingsPlanned: 4,
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ issues: [{ path: "recipeId", message: "Invalid id" }] });
  });

  it("refuses servings past the limit", async () => {
    const recipe = await as(alice).post("/api/recipes", { ...recipeBody, servings: 101 });
    expect(recipe.statusCode).toBe(400);
    expect(recipe.json()).toMatchObject({ issues: [{ path: "servings" }] });

    expect((await as(alice).post("/api/recipes", { ...recipeBody, servings: 100 })).statusCode).toBe(201);
  });
});
