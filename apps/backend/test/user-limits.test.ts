import { randomUUID } from "node:crypto";

import { PURCHASE_NO_ITEM_MESSAGE } from "@todo-app/shared/purchases";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { ObjectId, type Collection, type Document } from "mongodb";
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
    // Not even the Groceries bucket the list would have gone in.
    expect(await bucketsCollection().countDocuments({ userId: alice.userId })).toBe(0);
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

  it("counts the setting a merge makes for its target", async () => {
    // Merging an item with a store into one with no setting makes the target a setting to carry the store.
    expect((await as(alice).patch("/api/items", { itemKey: "milk", store: "Aldi" })).statusCode).toBe(200);
    await fill(asDocuments(itemSettingsCollection()), alice, USER_LIMITS.itemSettings.max - 1, (index) => ({
      itemKey: `filler ${index}`,
    }));

    expectLimitReached(await as(alice).patch("/api/items", { itemKey: "milk", mergeInto: "oat milk" }), "itemSettings");
    expect(await itemSettingsCollection().countDocuments({ userId: alice.userId })).toBe(USER_LIMITS.itemSettings.max);
    expect(await itemSettingsCollection().findOne({ userId: alice.userId, itemKey: "milk" })).not.toHaveProperty(
      "mergeInto",
    );

    // A target that has a setting takes the store into it, and a source with no store makes none.
    expect((await as(alice).patch("/api/items", { itemKey: "milk", mergeInto: "filler 0" })).statusCode).toBe(200);
    expect((await as(alice).patch("/api/items", { itemKey: "filler 1", mergeInto: "rice" })).statusCode).toBe(200);
    expect(await itemSettingsCollection().countDocuments({ userId: alice.userId })).toBe(USER_LIMITS.itemSettings.max);
  });

  it("lets a retried bulk add finish, counting only the entries it hasn't written", async () => {
    await fill(asDocuments(purchaseEventsCollection()), alice, USER_LIMITS.purchaseEvents.max - 8, (index) => ({
      occurrenceKey: `filler:${index}`,
    }));
    const requestId = randomUUID();
    const entries = ["Eggs", "Milk", "Bread", "Butter", "Rice", "Beans", "Apples", "Pears"].map((name) => ({ name }));

    // A first try that wrote 5 of its 8 entries before failing.
    expect((await as(alice).post("/api/purchases/bulk", { requestId, entries: entries.slice(0, 5) })).statusCode).toBe(
      201,
    );
    // The retry adds the other 3, which fit.
    const retry = await as(alice).post("/api/purchases/bulk", { requestId, entries });
    expect(retry.statusCode, retry.body).toBe(201);
    expect(retry.json<{ events: unknown[] }>().events).toHaveLength(8);
    expect(await purchaseEventsCollection().countDocuments({ userId: alice.userId })).toBe(
      USER_LIMITS.purchaseEvents.max,
    );

    expectLimitReached(
      await as(alice).post("/api/purchases/bulk", { requestId: randomUUID(), entries: [{ name: "Tea" }] }),
      "purchaseEvents",
    );
  });
});

describe("a request at a limit that fails for another reason", () => {
  // The user is told what is theirs to fix, not to delete records.
  it("refuses a purchase that names no item as such", async () => {
    await fill(asDocuments(purchaseEventsCollection()), alice, USER_LIMITS.purchaseEvents.max, (index) => ({
      occurrenceKey: `filler:${index}`,
    }));
    const response = await as(alice).post("/api/purchases", { name: "2 lbs" });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({ message: PURCHASE_NO_ITEM_MESSAGE });
  });

  it("refuses a task in a missing bucket as such", async () => {
    await fill(asDocuments(todosCollection()), alice, USER_LIMITS.todos.max);
    const response = await as(alice).post("/api/todos", {
      title: "One more",
      bucketId: new ObjectId().toHexString(),
      dueDate: null,
    });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ message: "Bucket not found" });
  });

  it("refuses a planned meal of a missing recipe as such", async () => {
    await fill(asDocuments(mealPlansCollection()), alice, USER_LIMITS.mealPlanEntries.max);
    const response = await as(alice).post("/api/meal-plans", {
      recipeId: new ObjectId().toHexString(),
      weekOf: WEEK_OF,
      dayOfWeek: "monday",
      slot: "dinner",
      servingsPlanned: 4,
    });
    expect(response.statusCode).toBe(404);
    expect(response.json()).toEqual({ message: "Recipe not found" });
  });

  it("refuses a bucket with a taken name as such", async () => {
    expect((await as(alice).post("/api/buckets", { name: "Pantry", color: "#FF8800" })).statusCode).toBe(201);
    await fill(asDocuments(bucketsCollection()), alice, USER_LIMITS.buckets.max - 1, (index) => ({
      name: `b${index}`,
    }));
    const response = await as(alice).post("/api/buckets", { name: "pantry", color: "#FF8800" });
    expect(response.statusCode).toBe(409);
    expect(response.json()).toEqual({ message: "A bucket with that name already exists" });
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
    expect(recipe.json()).toMatchObject({ issues: [{ path: "servings", message: "At most 100 servings" }] });

    expect((await as(alice).post("/api/recipes", { ...recipeBody, servings: 100 })).statusCode).toBe(201);
  });
});

describe("servings saved before the cap", () => {
  // Records saved before RECIPE_SERVINGS_MAX can hold more. They keep their
  // count through any edit and can lower it, but never raise it past the cap.

  /** A recipe of alice's saved with `servings`, as one from before the cap would be. */
  async function savedRecipe(servings: number): Promise<string> {
    const id = (await as(alice).post("/api/recipes", recipeBody)).json<{ id: string }>().id;
    await recipesCollection().updateOne({ _id: new ObjectId(id) }, { $set: { servings } });
    return id;
  }

  function plan(recipeId: string, servingsPlanned: number) {
    return as(alice).post("/api/meal-plans", {
      recipeId,
      weekOf: WEEK_OF,
      dayOfWeek: "monday",
      slot: "dinner",
      servingsPlanned,
    });
  }

  it("keeps a recipe's servings through an edit, and lets the edit lower them but not raise them", async () => {
    const id = await savedRecipe(150);
    const edit = (body: Json) => as(alice).patch(`/api/recipes/${id}`, body);

    // The recipe form sends every field back.
    const renamed = await edit({ ...recipeBody, name: "Big soup", servings: 150 });
    expect(renamed.statusCode, renamed.body).toBe(200);
    expect(renamed.json()).toMatchObject({ name: "Big soup", servings: 150 });

    expectServingsRefused(await edit({ servings: 151 }), "servings", 150);
    expect((await edit({ servings: 149 })).statusCode).toBe(200);
    expectServingsRefused(await edit({ servings: 150 }), "servings", 149);
    expect((await edit({ servings: 100 })).statusCode).toBe(200);
    expectServingsRefused(await edit({ servings: 101 }), "servings", 100);
  });

  it("lets a plan ask for what its recipe makes, and no more past the cap", async () => {
    const recipeId = await savedRecipe(150);
    expectServingsRefused(await plan(recipeId, 151), "servingsPlanned", 150);
    const entry = await plan(recipeId, 150);
    expect(entry.statusCode, entry.body).toBe(201);
    const entryUrl = `/api/meal-plans/${entry.json<{ id: string }>().id}`;

    expect((await as(alice).patch(entryUrl, { servingsPlanned: 149 })).statusCode).toBe(200);
    expect((await as(alice).patch(entryUrl, { servingsPlanned: 150 })).statusCode).toBe(200);
    expectServingsRefused(await as(alice).patch(entryUrl, { servingsPlanned: 151 }), "servingsPlanned", 150);
  });

  it("lets a planned meal saved past the cap be lowered, never raised", async () => {
    const recipeId = await savedRecipe(4);
    expectServingsRefused(await plan(recipeId, 101), "servingsPlanned", 100);
    const id = (await plan(recipeId, 4)).json<{ id: string }>().id;
    await mealPlansCollection().updateOne({ _id: new ObjectId(id) }, { $set: { servingsPlanned: 150 } });
    const entryUrl = `/api/meal-plans/${id}`;

    expect((await as(alice).patch(entryUrl, { include: false })).statusCode).toBe(200);
    expectServingsRefused(await as(alice).patch(entryUrl, { servingsPlanned: 151 }), "servingsPlanned", 150);
    expect((await as(alice).patch(entryUrl, { servingsPlanned: 149 })).statusCode).toBe(200);
    expectServingsRefused(await as(alice).patch(entryUrl, { servingsPlanned: 150 }), "servingsPlanned", 149);
  });
});

function expectServingsRefused(response: LightMyRequestResponse, path: string, ceiling: number): void {
  expect(response.statusCode, response.body).toBe(400);
  expect(response.json()).toEqual({
    message: "Invalid request",
    issues: [{ path, message: `At most ${ceiling} servings` }],
  });
}
