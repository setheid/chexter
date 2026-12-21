import { randomUUID } from "node:crypto";

import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { ObjectId, type Collection, type Document } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  utcDay,
  type Bucket,
  type CompleteTodoResponse,
  type GenerateShoppingListResponse,
  type ListBucketsResponse,
  type ListTodosResponse,
  type Todo,
} from "@todo-app/shared";
import type { CartLine, CartRun } from "@todo-app/shared/cart-runs";
import type { CombineSuggestion, CombineSuggestionsResponse } from "@todo-app/shared/combine-suggestions";
import type { ItemSetting, ListItemSettingsResponse } from "@todo-app/shared/item-settings";
import type { SavedKrogerStoreResponse } from "@todo-app/shared/kroger";
import type { ConnectKrogerResponse, KrogerConnectionResponse } from "@todo-app/shared/kroger-connection";
import type { MealIdeaBatch, MealIdeasResponse } from "@todo-app/shared/meal-ideas";
import type { Profile } from "@todo-app/shared/profile";
import type { RecipeDealsResponse } from "@todo-app/shared/recipe-deals";
import type { ListPurchaseEventsResponse, ListPurchaseItemsResponse, PurchaseEvent } from "@todo-app/shared/purchases";

import {
  bucketsCollection,
  cartRunsCollection,
  itemSettingsCollection,
  krogerSignInsCollection,
  krogerTokensCollection,
  llmUsageCollection,
  mealPlansCollection,
  profilesCollection,
  purchaseEventsCollection,
  recipesCollection,
  taskCompletionsCollection,
  todosCollection,
} from "../src/db/collections";
import { buildApp } from "../src/app";
import { FakeKrogerClient } from "../src/lib/adapters/kroger/fake";
import { FakeKrogerUserClient } from "../src/lib/adapters/kroger/user-fake";
import { FakeLlmClient } from "../src/lib/adapters/llm/fake";
import { utcMonth } from "../src/lib/adapters/llm/usage";
import {
  createUserSession,
  originHeaders,
  resetDb,
  startTestServer,
  stopTestServer,
  type TestUserSession,
} from "./helpers/server";

/**
 * Per-user isolation (Phase 1 T10): for every protected endpoint, user B can
 * neither read nor change user A's records. A record B does not own is
 * reported as not found, never as forbidden, so ids leak nothing. Lists only
 * ever contain the caller's own records.
 */

let app: FastifyInstance;
let alice: TestUserSession;
let bob: TestUserSession;

const WEEK_OF = "2026-06-29T00:00:00.000Z";

type Json = Record<string, unknown>;
/** A record as the API returns it: every resource has a string id. */
type ApiRecord = Json & { id: string };

function as(user: TestUserSession) {
  const cookies = user.cookies;
  return {
    get: (url: string) => app.inject({ method: "GET", url, cookies }),
    post: (url: string, payload?: Json) =>
      app.inject({ method: "POST", url, headers: originHeaders, cookies, payload }),
    patch: (url: string, payload: Json) =>
      app.inject({ method: "PATCH", url, headers: originHeaders, cookies, payload }),
    put: (url: string, payload: Json) => app.inject({ method: "PUT", url, headers: originHeaders, cookies, payload }),
    delete: (url: string) => app.inject({ method: "DELETE", url, headers: originHeaders, cookies }),
  };
}

function created(response: LightMyRequestResponse): ApiRecord {
  if (response.statusCode !== 201) {
    throw new Error(`create failed: ${response.statusCode} ${response.body}`);
  }
  return response.json<ApiRecord>();
}

async function createBucket(user: TestUserSession, name = "Errands"): Promise<ApiRecord> {
  return created(await as(user).post("/api/buckets", { name, color: "#FF8800" }));
}

async function createTodo(user: TestUserSession, title = "Buy milk", extra: Json = {}): Promise<ApiRecord> {
  return created(await as(user).post("/api/todos", { title, bucketId: null, dueDate: null, ...extra }));
}

async function createRecipe(user: TestUserSession, name = "Soup"): Promise<ApiRecord> {
  return created(
    await as(user).post("/api/recipes", {
      name,
      servings: 4,
      instructions: ["Simmer"],
      ingredients: [{ name: `${name} base`, quantity: "2 lb", storeQuantity: "2 lbs" }],
    }),
  );
}

async function createEntry(user: TestUserSession, recipeId: string, extra: Json = {}): Promise<ApiRecord> {
  return created(
    await as(user).post("/api/meal-plans", {
      recipeId,
      weekOf: WEEK_OF,
      dayOfWeek: "monday",
      slot: "dinner",
      servingsPlanned: 4,
      ...extra,
    }),
  );
}

function generate(user: TestUserSession, payload: Json = {}) {
  return as(user).post("/api/meal-plans/generate-shopping-list", { weekOf: WEEK_OF, ...payload });
}

type Resource = {
  name: string;
  path: string;
  listKey: string;
  collection: () => Collection<Document>;
  /** Create one record owned by `user` through the API; returns the response body. */
  create: (user: TestUserSession) => Promise<ApiRecord>;
  /** A PATCH body that would change the record. */
  update: Json;
};

const resources: Resource[] = [
  {
    name: "buckets",
    path: "/api/buckets",
    listKey: "buckets",
    collection: () => bucketsCollection() as unknown as Collection<Document>,
    create: (user) => createBucket(user),
    update: { name: "Renamed by B" },
  },
  {
    name: "todos",
    path: "/api/todos",
    listKey: "todos",
    collection: () => todosCollection() as unknown as Collection<Document>,
    create: (user) => createTodo(user),
    update: { title: "Renamed by B", isFlagged: true },
  },
  {
    name: "recipes",
    path: "/api/recipes",
    listKey: "recipes",
    collection: () => recipesCollection() as unknown as Collection<Document>,
    create: (user) => createRecipe(user),
    update: { name: "Renamed by B" },
  },
  {
    name: "meal plan entries",
    path: "/api/meal-plans",
    listKey: "entries",
    collection: () => mealPlansCollection() as unknown as Collection<Document>,
    create: async (user) => createEntry(user, (await createRecipe(user)).id),
    update: { dayOfWeek: "sunday", servingsPlanned: 1 },
  },
];

beforeAll(async () => {
  app = await startTestServer({ kroger: new FakeKrogerClient(), krogerUser: new FakeKrogerUserClient() });
});

afterAll(async () => {
  await stopTestServer();
});

beforeEach(async () => {
  await resetDb();
  alice = await createUserSession(app, { displayName: "Alice" });
  bob = await createUserSession(app, { displayName: "Bob" });
});

describe.each(resources)("$name", ({ path, listKey, collection, create, update }) => {
  it("lists only the caller's own records", async () => {
    const mine = await create(alice);

    const aliceList = (await as(alice).get(path)).json<Record<string, ApiRecord[]>>()[listKey];
    const bobList = (await as(bob).get(path)).json<Record<string, ApiRecord[]>>()[listKey];

    expect(aliceList.map((record) => record.id)).toContain(mine.id);
    expect(bobList).toEqual([]);
  });

  it("returns 404 when another user updates the record, and leaves it unchanged", async () => {
    const mine = await create(alice);
    const before = await collection().findOne({ _id: new ObjectId(mine.id) });

    const response = await as(bob).patch(`${path}/${mine.id}`, update);

    expect(response.statusCode).toBe(404);
    expect(await collection().findOne({ _id: new ObjectId(mine.id) })).toEqual(before);
  });

  it("returns 404 when another user deletes the record, and keeps it", async () => {
    const mine = await create(alice);

    const response = await as(bob).delete(`${path}/${mine.id}`);

    expect(response.statusCode).toBe(404);
    expect(await collection().findOne({ _id: new ObjectId(mine.id) })).not.toBeNull();
    // The owner still can.
    expect((await as(alice).delete(`${path}/${mine.id}`)).statusCode).toBe(204);
  });

  it("never sends userId to the client", async () => {
    const mine = await create(alice);
    const list = await as(alice).get(path);

    expect(mine).not.toHaveProperty("userId");
    expect(list.body).not.toContain("userId");
  });
});

describe("todos", () => {
  it("numbers each user's priorities from their own list, not the whole collection", async () => {
    await createTodo(alice, "A1");
    await createTodo(alice, "A2");

    const first = await createTodo(bob, "B1");

    expect(first.priorityOrder).toBe(0);
  });

  it("reorder with another user's ids changes nothing of theirs", async () => {
    const a1 = await createTodo(alice, "A1");
    const a2 = await createTodo(alice, "A2");
    const b1 = await createTodo(bob, "B1");

    const response = await as(bob).post("/api/todos/reorder", { orderedIds: [a2.id, a1.id, b1.id] });

    expect(response.statusCode).toBe(204);
    const bobTodos = (await as(bob).get("/api/todos")).json<ListTodosResponse>().todos;
    expect(bobTodos.map((todo) => [todo.id, todo.priorityOrder])).toEqual([[b1.id, 2]]);
    const aliceTodos = (await as(alice).get("/api/todos")).json<ListTodosResponse>().todos;
    expect(aliceTodos.map((todo) => [todo.id, todo.priorityOrder])).toEqual([
      [a1.id, 0],
      [a2.id, 1],
    ]);
  });

  it("refuses a todo in another user's bucket, or a bucket that doesn't exist", async () => {
    const aliceBucket = await createBucket(alice);

    for (const bucketId of [aliceBucket.id, new ObjectId().toHexString()]) {
      const response = await as(bob).post("/api/todos", { title: "Sneaky", bucketId, dueDate: null });
      expect(response.statusCode, String(bucketId)).toBe(404);
    }
    // A malformed id is refused by the request schema, on its field.
    const malformed = await as(bob).post("/api/todos", { title: "Sneaky", bucketId: "not-an-id", dueDate: null });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json()).toMatchObject({ issues: [{ path: "bucketId", message: "Invalid id" }] });
    expect(await todosCollection().countDocuments({ userId: bob.userId })).toBe(0);
  });

  it("refuses to move a todo into another user's bucket", async () => {
    const aliceBucket = await createBucket(alice);
    const bobTodo = await createTodo(bob, "B1");

    const response = await as(bob).patch(`/api/todos/${bobTodo.id}`, { bucketId: aliceBucket.id });

    expect(response.statusCode).toBe(404);
    const stored = await todosCollection().findOne({ _id: new ObjectId(bobTodo.id) });
    expect(stored?.bucketId).toBeNull();
  });

  it("flagging counts only the caller's flagged todos", async () => {
    await createTodo(alice, "A flagged", { isFlagged: true });
    const mine = await createTodo(bob, "B1");

    const response = await as(bob).patch(`/api/todos/${mine.id}`, { isFlagged: true });

    expect(response.json<Todo>().priorityOrder).toBe(0);
  });

  it("returns 404 when another user completes or reopens a todo, and changes nothing", async () => {
    const weekly = { freq: "weekly", interval: 1, byWeekday: null };
    const open = await createTodo(alice, "Water plants", { dueDate: "2026-11-23T00:00:00.000Z", recurrence: weekly });
    const done = await createTodo(alice, "Take out trash", { dueDate: "2026-11-23T00:00:00.000Z", recurrence: weekly });
    expect((await as(alice).post(`/api/todos/${done.id}/complete`, { today: "2026-11-23" })).statusCode).toBe(200);
    const before = await todosCollection()
      .find({}, { sort: { _id: 1 } })
      .toArray();

    expect((await as(bob).post(`/api/todos/${open.id}/complete`, { today: "2026-11-23" })).statusCode).toBe(404);
    expect((await as(bob).post(`/api/todos/${done.id}/reopen`)).statusCode).toBe(404);

    expect(
      await todosCollection()
        .find({}, { sort: { _id: 1 } })
        .toArray(),
    ).toEqual(before);
  });
});

describe("profile", () => {
  it("gives each user their own profile: one's save neither shows nor changes in the other's", async () => {
    const rules = [{ productTypeKey: "pasta", require: ["glutenFree"] }];
    expect((await as(alice).patch("/api/profile", { productTypeRules: rules, servingsDefault: 2 })).statusCode).toBe(
      200,
    );

    const bobs = (await as(bob).get("/api/profile")).json<Profile>();
    expect(bobs.productTypeRules).toEqual([]);
    expect(bobs.servingsDefault).toBeNull();

    expect((await as(bob).patch("/api/profile", { servingsDefault: 6 })).statusCode).toBe(200);
    const alices = (await as(alice).get("/api/profile")).json<Profile>();
    expect(alices.servingsDefault).toBe(2);
    expect(alices.productTypeRules).toHaveLength(1);
    expect(await profilesCollection().countDocuments()).toBe(2);
  });

  it("never sends userId to the client", async () => {
    await as(alice).patch("/api/profile", { servingsDefault: 2 });
    expect((await as(alice).get("/api/profile")).body).not.toContain("userId");
  });
});

describe("Kroger store", () => {
  it("saves each user's store on their own profile: one's choice or removal never touches the other's", async () => {
    expect((await as(alice).put("/api/kroger/store", { locationId: "00000001" })).statusCode).toBe(200);
    expect((await as(bob).get("/api/profile")).json<Profile>().krogerLocationId).toBeNull();

    expect((await as(bob).put("/api/kroger/store", { locationId: "00000002" })).statusCode).toBe(200);
    expect((await as(alice).get("/api/profile")).json<Profile>().krogerLocationId).toBe("00000001");

    expect((await as(bob).delete("/api/kroger/store")).statusCode).toBe(204);
    expect((await as(alice).get("/api/profile")).json<Profile>().krogerLocationId).toBe("00000001");
    expect((await as(bob).get("/api/profile")).json<Profile>().krogerLocationId).toBeNull();
  });

  it("shows each user only their own store", async () => {
    expect((await as(alice).put("/api/kroger/store", { locationId: "00000001" })).statusCode).toBe(200);
    expect((await as(bob).get("/api/kroger/store")).json<SavedKrogerStoreResponse>()).toEqual({
      locationId: null,
      store: null,
    });

    expect((await as(bob).put("/api/kroger/store", { locationId: "00000002" })).statusCode).toBe(200);
    expect((await as(alice).get("/api/kroger/store")).json<SavedKrogerStoreResponse>().locationId).toBe("00000001");
    expect((await as(bob).get("/api/kroger/store")).json<SavedKrogerStoreResponse>().locationId).toBe("00000002");
  });

  it("answers a store search the same for any user, and stores nothing for either", async () => {
    const aliceSearch = await as(alice).get("/api/kroger/stores?zip=00001");
    const bobSearch = await as(bob).get("/api/kroger/stores?zip=00001");
    expect(bobSearch.json()).toEqual(aliceSearch.json());
    expect(await profilesCollection().countDocuments()).toBe(0);
  });
});

describe("Kroger sign-in", () => {
  /** A sign-in started by `user`, and its fake page's Allow link as a path. */
  async function startSignIn(user: TestUserSession) {
    const { authorizeUrl } = (
      await as(user).post("/api/kroger/connect", { returnTo: "cart" })
    ).json<ConnectKrogerResponse>();
    const page = await app.inject({
      method: "GET",
      url: new URL(authorizeUrl).pathname + new URL(authorizeUrl).search,
    });
    const href = /<a href="([^"]+)">Allow<\/a>/.exec(page.body)![1].replaceAll("&amp;", "&");
    const allow = new URL(href);
    return `${allow.pathname}${allow.search}`;
  }

  const connection = async (user: TestUserSession) =>
    (await as(user).get("/api/kroger/connection")).json<KrogerConnectionResponse>().status;

  it("keeps each user's pending sign-in apart: another's state finishes nothing and deletes nothing", async () => {
    const aliceAllow = await startSignIn(alice);
    const bobAllow = await startSignIn(bob);
    expect(await krogerSignInsCollection().countDocuments()).toBe(2);

    const stolen = await as(bob).get(aliceAllow);
    expect(new URL(stolen.headers.location as string).searchParams.get("kroger")).toBe("failed");
    expect(await connection(bob)).toBe("none");
    expect(await krogerSignInsCollection().countDocuments({ userId: alice.userId })).toBe(1);

    const own = await as(alice).get(aliceAllow);
    expect(new URL(own.headers.location as string).searchParams.get("kroger")).toBe("linked");
    expect(await connection(alice)).toBe("linked");
    expect(await connection(bob)).toBe("none");
    // Bob's own sign-in is still his to finish.
    expect(await krogerSignInsCollection().countDocuments({ userId: bob.userId })).toBe(1);
    const bobOwn = await as(bob).get(bobAllow);
    expect(new URL(bobOwn.headers.location as string).searchParams.get("kroger")).toBe("linked");
  });

  it("shows each user only their own connection, and one's disconnect never touches the other's", async () => {
    await as(alice).get(await startSignIn(alice));
    expect(await connection(alice)).toBe("linked");
    expect(await connection(bob)).toBe("none");

    expect((await as(bob).post("/api/kroger/disconnect")).statusCode).toBe(204);
    expect(await connection(alice)).toBe("linked");
    expect(await krogerTokensCollection().countDocuments({ userId: alice.userId })).toBe(1);

    expect((await as(alice).post("/api/kroger/disconnect")).statusCode).toBe(204);
    expect(await connection(alice)).toBe("none");
  });

  it("starts a sign-in for the caller only, replacing only the caller's", async () => {
    await startSignIn(alice);
    const before = await krogerSignInsCollection().findOne({ userId: alice.userId });
    await startSignIn(bob);
    expect(await krogerSignInsCollection().findOne({ userId: alice.userId })).toEqual(before);
    const body = (await as(bob).get("/api/kroger/connection")).body;
    expect(body).not.toContain("userId");
  });
});

describe("Recipe deals", () => {
  async function recipeWith(user: TestUserSession, name: string, ingredients: string[]): Promise<ApiRecord> {
    return created(
      await as(user).post("/api/recipes", {
        name,
        servings: 2,
        instructions: [],
        ingredients: ingredients.map((ingredient) => ({ name: ingredient, quantity: "1", storeQuantity: "1" })),
      }),
    );
  }

  async function dealsFor(user: TestUserSession): Promise<RecipeDealsResponse> {
    const response = await as(user).get("/api/recipe-deals");
    expect(response.statusCode, response.body).toBe(200);
    return response.json<RecipeDealsResponse>();
  }

  it("ranks only the caller's recipes, at the caller's store, by the caller's rules", async () => {
    expect((await as(alice).put("/api/kroger/store", { locationId: "00000001" })).statusCode).toBe(200);
    const thighs = await recipeWith(alice, "Thighs", ["chicken thighs"]);
    const before = await dealsFor(alice);

    // Bob: another store, other recipes, a rule that would leave Alice's deals out.
    expect((await as(bob).put("/api/kroger/store", { locationId: "00000002" })).statusCode).toBe(200);
    const bobsSoup = await recipeWith(bob, "Onion soup", ["onion"]);
    await recipeWith(bob, "Bob's thighs", ["chicken thighs"]);
    expect(
      (
        await as(bob).patch("/api/profile", {
          productTypeRules: [{ productTypeKey: "chicken", require: ["organic"] }],
        })
      ).statusCode,
    ).toBe(200);

    const after = await dealsFor(alice);
    expect(after.recipes.map((recipe) => recipe.recipeId)).toEqual([thighs.id]);
    expect(after.deals).toEqual(before.deals);
    expect(after.store).toEqual(before.store);

    const bobs = await dealsFor(bob);
    expect(bobs.recipes.map((recipe) => recipe.recipeId)).not.toContain(thighs.id);
    expect(bobs.recipes.map((recipe) => recipe.recipeId)).toContain(bobsSoup.id);
    expect(bobs.store).not.toEqual(before.store);
  });

  it("is a 409 for a user with no store, whatever another user chose", async () => {
    expect((await as(alice).put("/api/kroger/store", { locationId: "00000001" })).statusCode).toBe(200);
    await recipeWith(bob, "Thighs", ["chicken thighs"]);
    expect((await as(bob).get("/api/recipe-deals")).statusCode).toBe(409);
  });
});

describe("cart runs (Phase 7 T4)", () => {
  async function groceriesOf(user: TestUserSession, ingredients: string[]) {
    expect((await as(user).put("/api/kroger/store", { locationId: "00000001" })).statusCode).toBe(200);
    const recipe = created(
      await as(user).post("/api/recipes", {
        name: "Breakfast",
        servings: 2,
        instructions: [],
        ingredients: ingredients.map((name) => ({ name, quantity: "1", storeQuantity: "1" })),
      }),
    );
    await createEntry(user, recipe.id);
    expect((await generate(user)).statusCode).toBe(200);
  }

  async function buildFor(user: TestUserSession): Promise<CartRun> {
    const started = await as(user).post("/api/cart-runs", { weekOf: "2026-06-29" });
    expect(started.statusCode, started.body).toBe(202);
    await app.cartRuns!.idle();
    const { id } = started.json<{ run: CartRun }>().run;
    return (await as(user).get(`/api/cart-runs/${id}`)).json<{ run: CartRun }>().run;
  }

  it("builds only from the caller's Groceries list, and shows each user only their own run", async () => {
    await groceriesOf(alice, ["milk", "butter"]);
    expect((await as(bob).put("/api/kroger/store", { locationId: "00000001" })).statusCode).toBe(200);
    // Bob's list is empty, whatever Alice's holds.
    expect((await as(bob).post("/api/cart-runs", { weekOf: "2026-06-29" })).statusCode).toBe(409);

    const run = await buildFor(alice);
    expect(run.lines.map((line) => line.itemKey).sort()).toEqual(["butter", "milk"]);
    expect((await as(bob).get("/api/cart-runs/current")).json()).toEqual({ run: null });
    expect((await as(alice).get("/api/cart-runs/current")).json<{ run: CartRun }>().run.id).toBe(run.id);
    expect(await cartRunsCollection().countDocuments({ userId: bob.userId })).toBe(0);
  });

  it("is a 404 when another user reads, changes, searches or deletes a run, and leaves it unchanged", async () => {
    await groceriesOf(alice, ["milk"]);
    const run = await buildFor(alice);
    const line: CartLine = run.lines[0];
    const before = await cartRunsCollection().findOne({ userId: alice.userId });

    expect((await as(bob).get(`/api/cart-runs/${run.id}`)).statusCode).toBe(404);
    expect((await as(bob).patch(`/api/cart-runs/${run.id}/lines/${line.id}`, { skip: "haveIt" })).statusCode).toBe(404);
    expect(
      (await as(bob).patch(`/api/cart-runs/${run.id}/lines/${line.id}`, { buyElsewhere: { store: "Costco" } }))
        .statusCode,
    ).toBe(404);
    expect(
      (await as(bob).post(`/api/cart-runs/${run.id}/lines/${line.id}/search`, { term: "olive oil" })).statusCode,
    ).toBe(404);
    expect((await as(bob).delete(`/api/cart-runs/${run.id}`)).statusCode).toBe(404);

    expect(await cartRunsCollection().findOne({ userId: alice.userId })).toEqual(before);
    expect(await itemSettingsCollection().countDocuments({ userId: bob.userId })).toBe(0);
    expect(await itemSettingsCollection().countDocuments({ userId: alice.userId, store: "Costco" })).toBe(0);
  });

  /** Links the user's Kroger account through the fake sign-in page. */
  async function linkKroger(user: TestUserSession) {
    const { authorizeUrl } = (
      await as(user).post("/api/kroger/connect", { returnTo: "cart" })
    ).json<ConnectKrogerResponse>();
    const page = await app.inject({
      method: "GET",
      url: new URL(authorizeUrl).pathname + new URL(authorizeUrl).search,
    });
    const allow = new URL(/<a href="([^"]+)">Allow<\/a>/.exec(page.body)![1].replaceAll("&amp;", "&"));
    const landed = await as(user).get(`${allow.pathname}${allow.search}`);
    expect(new URL(landed.headers.location as string).searchParams.get("kroger")).toBe("linked");
  }

  it("is a 404 when another user sends a run or marks it done, and leaves it unchanged (T5)", async () => {
    await groceriesOf(alice, ["butter"]);
    await linkKroger(alice);
    await linkKroger(bob);
    const run = await buildFor(alice);
    const before = await cartRunsCollection().findOne({ userId: alice.userId });

    const send = { requestId: "00000000-0000-4000-8000-000000000001" };
    expect((await as(bob).post(`/api/cart-runs/${run.id}/send`, send)).statusCode).toBe(404);
    expect((await as(bob).post(`/api/cart-runs/${run.id}/mark-done`, { today: "2026-06-29" })).statusCode).toBe(404);
    await app.cartRuns!.idle();
    expect(await cartRunsCollection().findOne({ userId: alice.userId })).toEqual(before);

    // Alice's own send, then Bob marking it done: still a 404, and her tasks stay active. Her line needs a look
    // first (an amount of "1" against a weighed size).
    const line: CartLine = run.lines[0];
    expect((await as(alice).patch(`/api/cart-runs/${run.id}/lines/${line.id}`, { confirm: true })).statusCode).toBe(
      200,
    );
    const sent = await as(alice).post(`/api/cart-runs/${run.id}/send`, send);
    expect(sent.statusCode, sent.body).toBe(202);
    await app.cartRuns!.idle();
    expect((await as(bob).post(`/api/cart-runs/${run.id}/mark-done`, { today: "2026-06-29" })).statusCode).toBe(404);
    expect((await as(bob).post(`/api/cart-runs/${run.id}/send`, send)).statusCode).toBe(404);
    expect(await todosCollection().countDocuments({ userId: alice.userId, status: "completed" })).toBe(0);
    expect(await purchaseEventsCollection().countDocuments({ userId: bob.userId })).toBe(0);
  });

  it("rates and buys elsewhere on the caller's own item settings only", async () => {
    await groceriesOf(alice, ["milk", "butter"]);
    await groceriesOf(bob, ["milk", "butter"]);
    const run = await buildFor(alice);
    const milk = run.lines.find((each) => each.itemKey === "milk")!;
    const butter = run.lines.find((each) => each.itemKey === "butter")!;
    expect(
      (await as(alice).patch(`/api/cart-runs/${run.id}/lines/${butter.id}`, { buyElsewhere: { store: "Costco" } }))
        .statusCode,
    ).toBe(200);
    expect(
      (
        await as(alice).patch(`/api/cart-runs/${run.id}/lines/${milk.id}`, {
          rate: { upc: milk.selectedUpc!, rating: "up" },
        })
      ).statusCode,
    ).toBe(200);
    expect(await itemSettingsCollection().countDocuments({ userId: bob.userId })).toBe(0);
    const bobs = await buildFor(bob);
    expect(bobs.lines.map((line) => line.itemKey).sort()).toEqual(["butter", "milk"]);
    expect(bobs.lines.find((line) => line.itemKey === "milk")!.pick).toBe("newForYou");
  });
});

describe("repeat suggestions", () => {
  /** Completes a new "Water plants" task as `user`, today. */
  async function completeWaterPlants(user: TestUserSession): Promise<CompleteTodoResponse> {
    const todo = await createTodo(user, "Water plants");
    const response = await as(user).post(`/api/todos/${todo.id}/complete`, { today: utcDay() });
    expect(response.statusCode, response.body).toBe(200);
    return response.json<CompleteTodoResponse>();
  }

  /** Logs `user`'s earlier completions of "Water plants", 14 and 7 days ago. */
  async function doneWeekly(user: TestUserSession) {
    const { userId } = user;
    await taskCompletionsCollection().insertMany(
      [14, 7].map((days) => {
        const completedAt = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
        return { userId, todoId: new ObjectId(), titleKey: "water plants", day: utcDay(completedAt), completedAt };
      }),
    );
  }

  it("counts only the caller's own completions", async () => {
    await doneWeekly(bob);
    expect((await completeWaterPlants(alice)).recurrenceSuggestion).toBeNull();
    expect((await completeWaterPlants(bob)).recurrenceSuggestion).toMatchObject({ freq: "weekly" });
  });

  it("dismisses a title for the caller only", async () => {
    await doneWeekly(alice);
    await doneWeekly(bob);
    expect((await as(bob).post("/api/profile/recurrence-dismissals", { titleKey: "Water plants" })).statusCode).toBe(
      204,
    );

    expect((await completeWaterPlants(alice)).recurrenceSuggestion).toMatchObject({ freq: "weekly" });
    expect((await as(alice).get("/api/profile")).json<Profile>().recurrenceDismissals).toEqual([]);
    expect((await completeWaterPlants(bob)).recurrenceSuggestion).toBeNull();
  });

  it("isn't held back by another user's repeating task of the same title", async () => {
    await doneWeekly(alice);
    await createTodo(bob, "Water plants", {
      dueDate: "2026-12-01T00:00:00.000Z",
      recurrence: { freq: "weekly", interval: 1, byWeekday: null },
    });
    expect((await completeWaterPlants(alice)).recurrenceSuggestion).toMatchObject({ freq: "weekly" });
  });
});

describe("purchases", () => {
  async function addPurchase(user: TestUserSession, name: string): Promise<PurchaseEvent> {
    return created(await as(user).post("/api/purchases", { name })) as unknown as PurchaseEvent;
  }

  async function totals(user: TestUserSession): Promise<Record<string, number>> {
    const { items } = (await as(user).get("/api/purchases")).json<ListPurchaseItemsResponse>();
    return Object.fromEntries(items.map((item) => [item.itemKey, item.totalPurchases]));
  }

  it("lists only the caller's own items and purchases", async () => {
    await addPurchase(alice, "Milk");

    expect(await totals(bob)).toEqual({});
    const bobEvents = (await as(bob).get("/api/purchases/events?itemKey=milk")).json<ListPurchaseEventsResponse>();
    expect(bobEvents.events).toEqual([]);
    expect(await totals(alice)).toEqual({ milk: 1 });
  });

  it("returns 404 when another user removes a purchase, and keeps it", async () => {
    const mine = await addPurchase(alice, "Milk");

    expect((await as(bob).delete(`/api/purchases/events/${mine.id}`)).statusCode).toBe(404);

    expect(await totals(alice)).toEqual({ milk: 1 });
    expect((await as(alice).delete(`/api/purchases/events/${mine.id}`)).statusCode).toBe(204);
  });

  it("adds purchases in bulk to the caller's history only, following the caller's merges", async () => {
    await addPurchase(bob, "Coriander");
    expect((await as(bob).patch("/api/items", { itemKey: "coriander", mergeInto: "cilantro" })).statusCode).toBe(200);

    const requestId = randomUUID();
    const response = await as(alice).post("/api/purchases/bulk", {
      requestId,
      entries: [{ name: "Coriander" }, { name: "Milk" }],
    });
    expect(response.statusCode, response.body).toBe(201);
    expect(response.body).not.toContain("userId");

    expect(await totals(alice)).toEqual({ coriander: 1, milk: 1 });
    expect(await totals(bob)).toEqual({ cilantro: 1 });

    // Alice's request id, sent by Bob, is a new request of his.
    const bobs = await as(bob).post("/api/purchases/bulk", { requestId, entries: [{ name: "Eggs" }] });
    expect(bobs.statusCode, bobs.body).toBe(201);
    expect(await totals(alice)).toEqual({ coriander: 1, milk: 1 });
    expect(await totals(bob)).toEqual({ cilantro: 1, egg: 1 });
  });

  it("removes an item from the caller's history only", async () => {
    await addPurchase(alice, "Milk");
    await addPurchase(bob, "Milk");

    expect((await as(bob).delete("/api/purchases/items?itemKey=milk")).statusCode).toBe(204);

    expect(await totals(alice)).toEqual({ milk: 1 });
    expect(await totals(bob)).toEqual({});
  });

  it("counts a completed Groceries task in its owner's history only", async () => {
    await createEntry(alice, (await createRecipe(alice, "Onion soup")).id);
    const { todos } = (await generate(alice)).json<GenerateShoppingListResponse>();

    expect((await as(alice).post(`/api/todos/${todos[0].id}/complete`, { today: "2026-11-23" })).statusCode).toBe(200);

    expect(await totals(alice)).toEqual({ "onion soup base": 1 });
    expect(await totals(bob)).toEqual({});
  });

  it("never sends userId to the client", async () => {
    const mine = await addPurchase(alice, "Milk");

    expect(mine).not.toHaveProperty("userId");
    expect((await as(alice).get("/api/purchases")).body).not.toContain("userId");
    expect((await as(alice).get("/api/purchases/events?itemKey=milk")).body).not.toContain("userId");
    expect(await purchaseEventsCollection().countDocuments({ userId: alice.userId })).toBe(1);
  });

  it("keeps product ratings to the user who gave them, under their own merges (Phase 7 T3)", async () => {
    const rate = (user: TestUserSession, itemKey: string, rating: "up" | "down" | null) =>
      as(user).patch("/api/items", {
        itemKey,
        productRating: { upc: "0001234567890", brand: null, description: "Example Milk", rating },
      });
    expect((await as(bob).patch("/api/items", { itemKey: "2% milk", mergeInto: "milk" })).statusCode).toBe(200);
    expect((await rate(alice, "2% milk", "up")).statusCode).toBe(200);

    expect((await rate(bob, "2% milk", "down")).json<ItemSetting>()).toMatchObject({ itemKey: "milk" });
    expect((await rate(bob, "milk", null)).statusCode).toBe(200);

    const products = async (user: TestUserSession) =>
      Object.fromEntries(
        (await as(user).get("/api/items"))
          .json<ListItemSettingsResponse>()
          .settings.map((setting) => [setting.itemKey, setting.products.map((product) => product.status)]),
      );
    expect(await products(alice)).toEqual({ "2% milk": ["approved"] });
    expect(await products(bob)).toEqual({ "2% milk": [], milk: [] });
  });
});

describe("receipt photos", () => {
  // The model is off in the suite's app, so the photo route has an app of its own, on the same database.
  let photos: FastifyInstance;
  const llm = new FakeLlmClient();
  const image = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]).toString("base64");

  beforeAll(async () => {
    photos = buildApp({ llm, receiptPhotos: true });
    await photos.ready();
  });

  afterAll(async () => {
    await photos.close();
  });

  function read(user: TestUserSession) {
    return photos.inject({
      method: "POST",
      url: "/api/purchases/receipt-photo",
      headers: originHeaders,
      cookies: user.cookies,
      payload: { images: [image] },
    });
  }

  it("meters each user's reading against their own budget, and adds to no one's history", async () => {
    const now = new Date();
    await llmUsageCollection().insertOne({
      month: utcMonth(now),
      userId: bob.userId,
      calls: {},
      inputTokens: 0,
      outputTokens: 0,
      costMicros: 3_000_000,
      createdAt: now,
      updatedAt: now,
    });

    const alices = await read(alice);
    expect(alices.statusCode, alices.body).toBe(200);
    expect(alices.body).not.toContain("userId");
    // Bob's spent budget is his alone.
    expect((await read(bob)).statusCode).toBe(429);

    expect(await llmUsageCollection().findOne({ userId: alice.userId })).toMatchObject({ calls: { receipt: 1 } });
    expect(await llmUsageCollection().findOne({ userId: bob.userId })).toMatchObject({ calls: {} });
    expect(await purchaseEventsCollection().countDocuments({})).toBe(0);
  });

  it("lets another user read while one user's reading runs", async () => {
    const sent = llm.calls.length;
    const release = llm.holdNext("receipt");
    const alices = read(alice);
    // Alice's call has taken the hold before Bob's is sent.
    await expect.poll(() => llm.calls.length).toBe(sent + 1);

    expect((await read(bob)).statusCode).toBe(200);
    release();
    expect((await alices).statusCode).toBe(200);
  });
});

describe("meal ideas", () => {
  // The model is off in the suite's app, so ideas have an app of their own, on the same database.
  let ideas: FastifyInstance;
  const llm = new FakeLlmClient();

  beforeAll(async () => {
    ideas = buildApp({ llm, kroger: null });
    await ideas.ready();
  });

  afterAll(async () => {
    await ideas.close();
  });

  function on(user: TestUserSession) {
    const { cookies } = user;
    return {
      get: (url: string) => ideas.inject({ method: "GET", url, cookies }),
      post: (url: string, payload: Json = {}) =>
        ideas.inject({ method: "POST", url, headers: originHeaders, cookies, payload }),
    };
  }

  async function alicesBatch(): Promise<MealIdeaBatch> {
    expect((await on(alice).post("/api/meal-ideas")).statusCode).toBe(202);
    await ideas.mealIdeas!.idle();
    return (await on(alice).get("/api/meal-ideas")).json<MealIdeasResponse>().batch!;
  }

  it("shows each user only their own batch and counts only their own week", async () => {
    const batch = await alicesBatch();
    expect(batch.status).toBe("ready");
    expect((await on(bob).get("/api/meal-ideas")).json<MealIdeasResponse>().batch).toBeNull();
    expect((await on(alice).get("/api/meal-ideas")).body).not.toContain("userId");
    // Alice's batch takes nothing from Bob's week.
    expect((await on(bob).post("/api/meal-ideas")).json<{ batch: MealIdeaBatch }>().batch.refreshesLeft).toBe(2);
    await ideas.mealIdeas!.idle();
  });

  it("is a 404 for feedback on another user's idea, and saving it as a recipe", async () => {
    const batch = await alicesBatch();
    const idea = batch.ideas[0];
    const feedback = await on(bob).post(`/api/meal-ideas/${batch.id}/ideas/${idea.id}/feedback`, {
      kind: "moreLikeThis",
    });
    expect(feedback.statusCode).toBe(404);
    const saved = await as(bob).post("/api/recipes", {
      name: idea.title,
      servings: 4,
      instructions: idea.steps,
      ingredients: idea.ingredients,
      fromIdea: { batchId: batch.id, ideaId: idea.id },
    });
    expect(saved.statusCode).toBe(404);
    const after = (await on(alice).get("/api/meal-ideas")).json<MealIdeasResponse>().batch!;
    expect(after.ideas[0]).toMatchObject({ feedback: null, savedRecipeId: null });
    expect(await recipesCollection().countDocuments({ userId: bob.userId })).toBe(0);
  });

  it("adds a never only to the caller's own profile", async () => {
    const batch = await alicesBatch();
    const idea = batch.ideas[0];
    const response = await on(alice).post(`/api/meal-ideas/${batch.id}/ideas/${idea.id}/feedback`, {
      kind: "notForMe",
      reason: "cuisine",
      trait: idea.cuisine,
      never: true,
    });
    expect(response.statusCode, response.body).toBe(200);
    expect((await as(alice).get("/api/profile")).json<Profile>().neverSuggest).toEqual([
      { kind: "cuisine", key: idea.cuisine },
    ]);
    expect((await as(bob).get("/api/profile")).json<Profile>().neverSuggest).toEqual([]);
  });

  it("learns tastes from the caller's own recipes, plans and feedback, and corrects only the caller's", async () => {
    const thighs = created(
      await as(alice).post("/api/recipes", {
        name: "Thighs",
        servings: 4,
        instructions: ["Roast"],
        ingredients: [{ name: "chicken thighs", quantity: "2 lb", storeQuantity: "2 lbs" }],
      }),
    );
    await createEntry(alice, thighs.id);
    const batch = await alicesBatch();
    const idea = batch.ideas.find((each) => each.cuisine)!;
    expect(
      (
        await on(alice).post(`/api/meal-ideas/${batch.id}/ideas/${idea.id}/feedback`, {
          kind: "notForMe",
          reason: "cuisine",
          trait: idea.cuisine,
          never: true,
        })
      ).statusCode,
    ).toBe(200);
    const tastesOf = async (user: TestUserSession) =>
      (await on(user).get("/api/tastes")).json<{ likes: unknown[]; dislikes: unknown[]; neverSuggest: unknown[] }>();

    const alices = await tastesOf(alice);
    expect(alices.likes).not.toEqual([]);
    expect(alices.neverSuggest).toEqual([expect.objectContaining({ kind: "cuisine", key: idea.cuisine })]);
    expect(await tastesOf(bob)).toEqual({ likes: [], dislikes: [], neverSuggest: [] });
    expect((await on(alice).get("/api/tastes")).body).not.toContain("userId");

    // Bob's corrections touch only his own profile.
    expect(
      (
        await ideas.inject({
          method: "DELETE",
          url: "/api/tastes/never-suggest",
          headers: originHeaders,
          cookies: bob.cookies,
          payload: { kind: "cuisine", key: idea.cuisine },
        })
      ).statusCode,
    ).toBe(200);
    expect((await on(bob).post("/api/tastes/forget", { kind: "ingredient", key: "chicken thigh" })).statusCode).toBe(
      200,
    );
    expect(await tastesOf(alice)).toEqual(alices);
    expect((await as(alice).get("/api/profile")).json<Profile>().forgottenTastes).toEqual([]);
    expect((await as(bob).get("/api/profile")).json<Profile>().forgottenTastes).toHaveLength(1);

    // Undo too: Bob's puts back nothing of Alice's, and Alice's undoes only her own.
    expect((await on(alice).post("/api/tastes/forget", { kind: "cuisine", key: "thai" })).statusCode).toBe(200);
    expect((await on(bob).post("/api/tastes/unforget", { kind: "cuisine", key: "thai" })).statusCode).toBe(200);
    expect((await on(bob).post("/api/tastes/never-suggest", { kind: "cuisine", key: "greek" })).statusCode).toBe(200);
    const alicesProfile = (await as(alice).get("/api/profile")).json<Profile>();
    expect(alicesProfile.forgottenTastes.map((taste) => taste.key)).toEqual(["thai"]);
    expect(alicesProfile.neverSuggest).toEqual([{ kind: "cuisine", key: idea.cuisine }]);
    expect(
      (await on(alice).post("/api/tastes/unforget", { kind: "ingredient", key: "chicken thigh" })).statusCode,
    ).toBe(200);
    expect((await as(bob).get("/api/profile")).json<Profile>().forgottenTastes).toHaveLength(1);
  });
});

describe("combine suggestions", () => {
  // The model is off in the suite's app, so suggestions have an app of their own, on the same database.
  let combines: FastifyInstance;
  const llm = new FakeLlmClient();

  beforeAll(async () => {
    combines = buildApp({ llm });
    await combines.ready();
  });

  afterAll(async () => {
    await combines.close();
  });

  async function suggest(user: TestUserSession): Promise<CombineSuggestion[]> {
    const response = await combines.inject({
      method: "POST",
      url: "/api/items/combine-suggestions",
      headers: originHeaders,
      cookies: user.cookies,
    });
    expect(response.statusCode, response.body).toBe(200);
    expect(response.body).not.toContain("userId");
    return response.json<CombineSuggestionsResponse>().pairs;
  }

  it("sends and pairs only the caller's own items, and honors only their own marks", async () => {
    created(await as(alice).post("/api/purchases", { name: "Chicken breast" }));
    created(await as(alice).post("/api/purchases", { name: "Chix breast bnls" }));
    created(await as(bob).post("/api/purchases", { name: "Brown eggs" }));
    created(await as(bob).post("/api/purchases", { name: "Example Farms brown eggs" }));
    created(await as(bob).post("/api/purchases", { name: "Chix breast bnls" }));

    expect((await suggest(alice)).map((pair) => pair.from)).toEqual(["chix breast bnl"]);
    const sent = JSON.stringify(llm.calls.at(-1)!.request.content);
    expect(sent).not.toContain("egg");

    // Bob's mark is his alone: Alice's pair is still suggested.
    expect(
      (await as(bob).patch("/api/items", { itemKey: "chix breast bnl", distinctFrom: { add: "chicken breast" } }))
        .statusCode,
    ).toBe(200);
    expect((await suggest(bob)).map((pair) => pair.from)).toEqual(["example farms brown egg"]);
    expect((await suggest(alice)).map((pair) => pair.from)).toEqual(["chix breast bnl"]);

    expect(await llmUsageCollection().findOne({ userId: alice.userId })).toMatchObject({ calls: { combines: 2 } });
    expect(await llmUsageCollection().findOne({ userId: bob.userId })).toMatchObject({ calls: { combines: 1 } });
  });

  it("can't combine another user's suggested pair", async () => {
    created(await as(alice).post("/api/purchases", { name: "Chicken breast" }));
    created(await as(alice).post("/api/purchases", { name: "Chix breast bnls" }));
    const [pair] = await suggest(alice);

    // Bob's combine is his own setting: it moves none of Alice's purchases.
    expect((await as(bob).patch("/api/items", { itemKey: pair.from, mergeInto: pair.into })).statusCode).toBe(200);
    const { items } = (await as(alice).get("/api/purchases")).json<ListPurchaseItemsResponse>();
    expect(items.map((item) => item.itemKey).sort()).toEqual(["chicken breast", "chix breast bnl"]);
  });
});

describe("item settings", () => {
  async function settings(user: TestUserSession): Promise<ItemSetting[]> {
    return (await as(user).get("/api/items")).json<ListItemSettingsResponse>().settings;
  }

  it("keeps each user's settings apart", async () => {
    expect((await as(alice).patch("/api/items", { itemKey: "milk", store: "Costco" })).statusCode).toBe(200);

    expect(await settings(bob)).toEqual([]);

    expect((await as(bob).patch("/api/items", { itemKey: "milk", store: "Aldi" })).statusCode).toBe(200);
    expect((await settings(alice)).map((setting) => setting.store)).toEqual(["Costco"]);
    expect(await itemSettingsCollection().countDocuments()).toBe(2);
  });

  it("merges only the caller's items and purchases", async () => {
    for (const user of [alice, bob]) {
      created(await as(user).post("/api/purchases", { name: "Coriander" }));
      created(await as(user).post("/api/purchases", { name: "Cilantro" }));
    }
    await as(alice).patch("/api/items", { itemKey: "chinese parsley", mergeInto: "coriander" });

    expect((await as(bob).patch("/api/items", { itemKey: "coriander", mergeInto: "cilantro" })).statusCode).toBe(200);

    const { items } = (await as(alice).get("/api/purchases")).json<ListPurchaseItemsResponse>();
    expect(Object.fromEntries(items.map((item) => [item.itemKey, item.totalPurchases]))).toEqual({
      coriander: 1,
      cilantro: 1,
    });
    // Alice's merge into coriander isn't repointed by Bob's.
    expect((await settings(alice)).map((setting) => setting.mergeInto)).toEqual(["coriander"]);
  });

  it("never sends userId to the client", async () => {
    const response = await as(alice).patch("/api/items", { itemKey: "milk", store: "Costco" });

    expect(response.body).not.toContain("userId");
    expect((await as(alice).get("/api/items")).body).not.toContain("userId");
  });
});

describe("buckets", () => {
  it("lets two users each have a bucket with the same name", async () => {
    await createBucket(alice, "Groceries");

    const response = await as(bob).post("/api/buckets", { name: "groceries", color: "#00FF00" });

    expect(response.statusCode).toBe(201);
    expect(response.json<Bucket>().sortOrder).toBe(0);
  });

  it("lets only one of two concurrent same-name creates through", async () => {
    const responses = await Promise.all([
      as(alice).post("/api/buckets", { name: "Errands", color: "#FF8800" }),
      as(alice).post("/api/buckets", { name: "errands", color: "#FF8800" }),
    ]);

    expect(responses.map((response) => response.statusCode).sort()).toEqual([201, 409]);
    expect(await bucketsCollection().countDocuments({ userId: alice.userId })).toBe(1);
  });

  it("refuses renaming a bucket onto another of the user's names", async () => {
    await createBucket(alice, "Errands");
    const other = await createBucket(alice, "Chores");

    const response = await as(alice).patch(`/api/buckets/${other.id}`, { name: "ERRANDS" });

    expect(response.statusCode).toBe(409);
  });

  it("deleting a bucket removes only the owner's todos in it", async () => {
    const aliceBucket = await createBucket(alice, "Shared name");
    const bobBucket = await createBucket(bob, "Shared name");
    await createTodo(alice, "A in bucket", { bucketId: aliceBucket.id });
    const bobTodo = await createTodo(bob, "B in bucket", { bucketId: bobBucket.id });

    expect((await as(alice).delete(`/api/buckets/${aliceBucket.id}`)).statusCode).toBe(204);

    const bobTodos = (await as(bob).get("/api/todos")).json<ListTodosResponse>().todos;
    expect(bobTodos.map((todo) => todo.id)).toEqual([bobTodo.id]);
  });

  it("clearing completed tasks is a 404 on another user's list, and clears only the owner's", async () => {
    const aliceBucket = await createBucket(alice, "Shared name");
    const bobBucket = await createBucket(bob, "Shared name");
    const aliceTodo = await createTodo(alice, "A done", { bucketId: aliceBucket.id });
    const bobTodo = await createTodo(bob, "B done", { bucketId: bobBucket.id });
    for (const [user, todo] of [
      [alice, aliceTodo],
      [bob, bobTodo],
    ] as const) {
      expect((await as(user).post(`/api/todos/${todo.id}/complete`, { today: utcDay() })).statusCode).toBe(200);
    }

    expect((await as(bob).delete(`/api/buckets/${aliceBucket.id}/completed`)).statusCode).toBe(404);
    expect((await as(alice).get("/api/todos")).json<ListTodosResponse>().todos.map((todo) => todo.id)).toEqual([
      aliceTodo.id,
    ]);

    const cleared = await as(alice).delete(`/api/buckets/${aliceBucket.id}/completed`);
    expect(cleared.json()).toEqual({ deletedIds: [aliceTodo.id] });
    expect((await as(bob).get("/api/todos")).json<ListTodosResponse>().todos.map((todo) => todo.id)).toEqual([
      bobTodo.id,
    ]);
  });
});

describe("meal plans", () => {
  it("refuses an entry that points at another user's recipe", async () => {
    const aliceRecipe = await createRecipe(alice);

    const response = await as(bob).post("/api/meal-plans", {
      recipeId: aliceRecipe.id,
      weekOf: WEEK_OF,
      dayOfWeek: "monday",
      slot: "dinner",
      servingsPlanned: 2,
    });

    expect(response.statusCode).toBe(404);
    expect(await mealPlansCollection().countDocuments({ userId: bob.userId })).toBe(0);
  });

  it("refuses to repoint an entry at another user's recipe", async () => {
    const aliceRecipe = await createRecipe(alice);
    const bobEntry = await createEntry(bob, (await createRecipe(bob)).id);

    const response = await as(bob).patch(`/api/meal-plans/${bobEntry.id}`, { recipeId: aliceRecipe.id });

    expect(response.statusCode).toBe(404);
    const stored = await mealPlansCollection().findOne({ _id: new ObjectId(bobEntry.id) });
    expect(stored?.recipeId.toHexString()).toBe(bobEntry.recipeId);
  });

  it("generates a shopping list from the caller's plan only", async () => {
    await createEntry(alice, (await createRecipe(alice, "Alice chili")).id);
    await createEntry(bob, (await createRecipe(bob, "Bob stew")).id);

    const bobResponse = await generate(bob);

    expect(bobResponse.statusCode).toBe(200);
    const titles = bobResponse.json<GenerateShoppingListResponse>().todos.map((todo) => todo.title);
    expect(titles).toEqual(["Bob stew base"]);
  });

  it("gives each user their own Groceries bucket and writes nothing into the other's", async () => {
    await createEntry(alice, (await createRecipe(alice, "Alice chili")).id);

    const aliceGenerated = (await generate(alice)).json<GenerateShoppingListResponse>();
    const bobGenerated = (await generate(bob)).json<GenerateShoppingListResponse>();

    expect(bobGenerated.todos).toEqual([]);
    expect(bobGenerated.bucketId).not.toBe(aliceGenerated.bucketId);
    const bobBuckets = (await as(bob).get("/api/buckets")).json<ListBucketsResponse>().buckets;
    expect(bobBuckets.map((bucket) => bucket.id)).toEqual([bobGenerated.bucketId]);
    expect((await as(bob).get("/api/todos")).json<ListTodosResponse>().todos).toEqual([]);

    const aliceTodos = (await as(alice).get("/api/todos")).json<ListTodosResponse>().todos;
    expect(aliceTodos.map((todo) => [todo.title, todo.bucketId])).toEqual([
      ["Alice chili base", aliceGenerated.bucketId],
    ]);
  });

  it("never takes over a bucket the user made under the Groceries name", async () => {
    const mine = created(
      await as(alice).post("/api/buckets", { name: "groceries", type: "packing", color: "#FF8800" }),
    );
    await as(alice).patch(`/api/buckets/${mine.id}`, { archivedAt: new Date().toISOString() });
    await createEntry(alice, (await createRecipe(alice, "Alice chili")).id);

    const generated = (await generate(alice)).json<GenerateShoppingListResponse>();

    expect(generated.bucketId).not.toBe(mine.id);
    const buckets = (await as(alice).get("/api/buckets")).json<ListBucketsResponse>().buckets;
    const byId = new Map(buckets.map((bucket) => [bucket.id, bucket]));
    expect(byId.get(mine.id)).toMatchObject({ name: "groceries", type: "packing", system: null });
    expect(byId.get(mine.id)?.archivedAt).not.toBeNull();
    expect(byId.get(generated.bucketId)).toMatchObject({
      name: "Groceries 2",
      type: "shopping",
      system: "groceries",
      archivedAt: null,
    });
  });

  it("keeps using the Groceries bucket after the user renames, retypes or archives it", async () => {
    await createEntry(alice, (await createRecipe(alice, "Alice chili")).id);
    const first = (await generate(alice)).json<GenerateShoppingListResponse>();
    await as(alice).patch(`/api/buckets/${first.bucketId}`, {
      name: "Food shop",
      type: "general",
      archivedAt: new Date().toISOString(),
    });

    const second = (await generate(alice)).json<GenerateShoppingListResponse>();

    expect(second.bucketId).toBe(first.bucketId);
    const buckets = (await as(alice).get("/api/buckets")).json<ListBucketsResponse>().buckets;
    expect(buckets).toHaveLength(1);
    expect(buckets[0]).toMatchObject({ name: "Food shop", type: "general", system: "groceries", archivedAt: null });
  });

  it("creates one Groceries bucket when two generates race", async () => {
    await createEntry(alice, (await createRecipe(alice, "Alice chili")).id);

    const [first, second] = await Promise.all([generate(alice), generate(alice)]);

    expect([first.statusCode, second.statusCode]).toEqual([200, 200]);
    expect(first.json<GenerateShoppingListResponse>().bucketId).toBe(
      second.json<GenerateShoppingListResponse>().bucketId,
    );
    expect(await bucketsCollection().countDocuments({ userId: alice.userId })).toBe(1);
  });

  it("regenerating with an exclusion deletes only the caller's generated task", async () => {
    await createEntry(alice, (await createRecipe(alice, "Onion soup")).id);
    await createEntry(bob, (await createRecipe(bob, "Onion soup")).id);
    await generate(alice);
    await generate(bob);

    await generate(bob, { excludedIngredientNames: ["onion soup base"] });

    expect(await todosCollection().countDocuments({ userId: bob.userId, source: "mealPlan" })).toBe(0);
    expect(await todosCollection().countDocuments({ userId: alice.userId, source: "mealPlan" })).toBe(1);
  });
});
