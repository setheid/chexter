import type { FastifyInstance } from "fastify";
import { Collection, ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  GenerateShoppingListResponse,
  ListMealPlanEntriesResponse,
  MealPlanEntry,
  Recipe,
} from "@todo-app/shared";

import { mealPlansCollection, recipesCollection, todosCollection } from "../src/db/collections";
import { getDb } from "../src/db/mongo";
import { deleteRecipe } from "../src/modules/recipes/service";
import { originalCollectionMethod } from "./helpers/collection-methods";
import { createUserSession, originHeaders, resetDb, startTestServer, stopTestServer } from "./helpers/server";

let app: FastifyInstance;
let cookies: Record<string, string>;
let userId: ObjectId;

const WEEK_OF = "2026-06-29T00:00:00.000Z";

async function createRecipe(payload: Record<string, unknown>) {
  const response = await app.inject({ method: "POST", headers: originHeaders, url: "/api/recipes", cookies, payload });
  if (response.statusCode !== 201) {
    throw new Error(`recipe create failed: ${response.statusCode} ${response.body}`);
  }
  return response.json<Recipe>();
}

async function addEntry(payload: Record<string, unknown>) {
  return app.inject({ method: "POST", headers: originHeaders, url: "/api/meal-plans", cookies, payload });
}

async function generate(weekOf = WEEK_OF) {
  return app.inject({
    method: "POST",
    headers: originHeaders,
    url: "/api/meal-plans/generate-shopping-list",
    cookies,
    payload: { weekOf },
  });
}

beforeAll(async () => {
  app = await startTestServer();
});

afterAll(async () => {
  await stopTestServer();
});

beforeEach(async () => {
  await resetDb();
  ({ cookies, userId } = await createUserSession(app));
});

describe("meal-plan entry CRUD", () => {
  it("rejects unauthenticated access", async () => {
    const response = await app.inject({ method: "GET", url: "/api/meal-plans" });
    expect(response.statusCode).toBe(401);
  });

  it("creates an entry with a day and slot assignment, defaulting include to true", async () => {
    const recipe = await createRecipe({
      name: "Soup",
      servings: 4,
      instructions: ["Simmer"],
      ingredients: [{ name: "Carrot", quantity: "3 each", storeQuantity: "3 each" }],
    });

    const response = await addEntry({
      recipeId: recipe.id,
      weekOf: WEEK_OF,
      dayOfWeek: "monday",
      slot: "dinner",
      servingsPlanned: 4,
    });
    expect(response.statusCode).toBe(201);
    const body = response.json<MealPlanEntry>();
    expect(body.recipeId).toBe(recipe.id);
    expect(body.dayOfWeek).toBe("monday");
    expect(body.slot).toBe("dinner");
    expect(body.servingsPlanned).toBe(4);
    expect(body.include).toBe(true);
  });

  it("rejects an entry for a missing recipe", async () => {
    const response = await addEntry({
      recipeId: "507f1f77bcf86cd799439011",
      weekOf: WEEK_OF,
      dayOfWeek: "tuesday",
      slot: "lunch",
      servingsPlanned: 2,
    });
    expect(response.statusCode).toBe(404);
  });

  it("rejects an entry with no slot", async () => {
    const recipe = await createRecipe({
      name: "Soup",
      servings: 4,
      instructions: ["Simmer"],
      ingredients: [{ name: "Carrot", quantity: "3 each", storeQuantity: "3 each" }],
    });
    const response = await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", servingsPlanned: 4 });
    expect(response.statusCode).toBe(400);
  });

  it("updates an entry's day, slot, and servings", async () => {
    const recipe = await createRecipe({
      name: "Pasta",
      servings: 2,
      instructions: ["Boil"],
      ingredients: [{ name: "Pasta", quantity: "1 box", storeQuantity: "1 box" }],
    });
    const entry = (
      await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "lunch", servingsPlanned: 2 })
    ).json<MealPlanEntry>();

    const response = await app.inject({
      method: "PATCH",
      headers: originHeaders,
      url: `/api/meal-plans/${entry.id}`,
      cookies,
      payload: { dayOfWeek: "friday", slot: "dinner", servingsPlanned: 6 },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<MealPlanEntry>();
    expect(body.dayOfWeek).toBe("friday");
    expect(body.slot).toBe("dinner");
    expect(body.servingsPlanned).toBe(6);
    expect(body.recipeId).toBe(recipe.id); // unchanged
  });

  it("toggles include without touching other fields", async () => {
    const recipe = await createRecipe({
      name: "Pasta",
      servings: 2,
      instructions: ["Boil"],
      ingredients: [{ name: "Pasta", quantity: "1 box", storeQuantity: "1 box" }],
    });
    const entry = (
      await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "lunch", servingsPlanned: 2 })
    ).json<MealPlanEntry>();

    const response = await app.inject({
      method: "PATCH",
      headers: originHeaders,
      url: `/api/meal-plans/${entry.id}`,
      cookies,
      payload: { include: false },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<MealPlanEntry>();
    expect(body.include).toBe(false);
    expect(body.servingsPlanned).toBe(2);
  });

  it("deletes an entry", async () => {
    const recipe = await createRecipe({
      name: "Salad",
      servings: 1,
      instructions: ["Toss"],
      ingredients: [{ name: "Lettuce", quantity: "1 head", storeQuantity: "1 head" }],
    });
    const entry = (
      await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "sunday", slot: "dinner", servingsPlanned: 1 })
    ).json<MealPlanEntry>();

    const response = await app.inject({
      method: "DELETE",
      headers: originHeaders,
      url: `/api/meal-plans/${entry.id}`,
      cookies,
    });
    expect(response.statusCode).toBe(204);

    const list = await app.inject({ method: "GET", url: "/api/meal-plans", cookies });
    expect(list.json<ListMealPlanEntriesResponse>().entries).toHaveLength(0);
  });
});

describe("meal-plan entries and a deleted recipe", () => {
  const soup = {
    name: "Soup",
    servings: 4,
    instructions: ["Simmer"],
    ingredients: [{ name: "Carrot", quantity: "3", storeQuantity: "3" }],
  };

  it("deletes a recipe's entries with it", async () => {
    const recipe = await createRecipe(soup);
    await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 4 });

    const deleted = await app.inject({
      method: "DELETE",
      headers: originHeaders,
      url: `/api/recipes/${recipe.id}`,
      cookies,
    });
    expect(deleted.statusCode).toBe(204);

    const list = await app.inject({ method: "GET", url: "/api/meal-plans", cookies });
    expect(list.json<ListMealPlanEntriesResponse>().entries).toEqual([]);
  });

  it("does not leave a new entry pointing at a recipe deleted after the ownership check", async () => {
    const recipe = await createRecipe(soup);
    const original = originalCollectionMethod("insertOne");
    const spy = vi.spyOn(Collection.prototype, "insertOne").mockImplementation(async function (
      this: Collection,
      ...args: unknown[]
    ) {
      if (this.collectionName === "mealPlans") {
        spy.mockRestore();
        await deleteRecipe(userId, new ObjectId(recipe.id));
      }
      return original.apply(this, args);
    } as never);
    try {
      const response = await addEntry({
        recipeId: recipe.id,
        weekOf: WEEK_OF,
        dayOfWeek: "monday",
        slot: "dinner",
        servingsPlanned: 4,
      });
      expect(response.statusCode).toBe(404);
    } finally {
      spy.mockRestore();
    }
    expect(await mealPlansCollection().countDocuments({ recipeId: new ObjectId(recipe.id) })).toBe(0);
  });

  it("takes back a move to a recipe deleted after the ownership check", async () => {
    const kept = await createRecipe(soup);
    const doomed = await createRecipe({ ...soup, name: "Stew" });
    const entry = (
      await addEntry({ recipeId: kept.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 4 })
    ).json<MealPlanEntry>();

    const original = originalCollectionMethod("updateOne");
    const spy = vi.spyOn(Collection.prototype, "updateOne").mockImplementation(async function (
      this: Collection,
      ...args: unknown[]
    ) {
      if (this.collectionName === "mealPlans") {
        spy.mockRestore();
        await deleteRecipe(userId, new ObjectId(doomed.id));
      }
      return original.apply(this, args);
    } as never);
    try {
      const response = await app.inject({
        method: "PATCH",
        headers: originHeaders,
        url: `/api/meal-plans/${entry.id}`,
        cookies,
        payload: { recipeId: doomed.id, servingsPlanned: 8 },
      });
      expect(response.statusCode).toBe(404);
    } finally {
      spy.mockRestore();
    }

    const after = await mealPlansCollection().findOne({ _id: new ObjectId(entry.id) });
    expect(after?.recipeId.toHexString()).toBe(kept.id);
    expect(after?.servingsPlanned).toBe(4);
  });
});

describe("generate shopping list", () => {
  it("returns an empty list (but a real groceries bucket) for a week with no entries", async () => {
    const response = await generate();
    expect(response.statusCode).toBe(200);
    const body = response.json<GenerateShoppingListResponse>();
    expect(body.bucketId).toBeTruthy();
    expect(body.todos).toHaveLength(0);
  });

  it("returns only this run's list, under the Groceries bucket's current name", async () => {
    const recipe = await createRecipe({
      name: "Chili",
      servings: 4,
      instructions: ["Simmer"],
      ingredients: [{ name: "Ground beef", quantity: "1 lb", storeQuantity: "1 lb" }],
    });
    const other = await createRecipe({
      name: "Omelette",
      servings: 2,
      instructions: ["Cook"],
      ingredients: [{ name: "Eggs", quantity: "4 each", storeQuantity: "4 each" }],
    });
    const nextWeek = "2026-07-06T00:00:00.000Z";
    await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 4 });
    await addEntry({
      recipeId: other.id,
      weekOf: nextWeek,
      dayOfWeek: "monday",
      slot: "breakfast",
      servingsPlanned: 2,
    });

    const first = (await generate()).json<GenerateShoppingListResponse>();
    expect(first.bucketName).toBe("Groceries");
    await app.inject({
      method: "PATCH",
      headers: originHeaders,
      url: `/api/buckets/${first.bucketId}`,
      cookies,
      payload: { name: "Food shop" },
    });

    // Week 1's beef is still in the bucket, but it isn't part of week 2's list.
    const second = (await generate(nextWeek)).json<GenerateShoppingListResponse>();
    expect(second.bucketName).toBe("Food shop");
    expect(second.todos.map((todo) => todo.title)).toEqual(["Eggs"]);
  });

  it("creates grocery tasks scaled by planned servings", async () => {
    const recipe = await createRecipe({
      name: "Chicken bake",
      servings: 4,
      instructions: ["Bake"],
      ingredients: [{ name: "Chicken thighs", quantity: "2 lb", storeQuantity: "2 lbs" }],
    });
    // 6 planned / 4 base = 1.5x -> "2 lbs" becomes "3 lbs".
    await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 6 });

    const response = await generate();
    expect(response.statusCode).toBe(200);
    const todos = response.json<GenerateShoppingListResponse>().todos;
    expect(todos).toHaveLength(1);
    expect(todos[0].title).toBe("Chicken thighs");
    expect(todos[0].source).toBe("mealPlan");
    expect(todos[0].notes).toBe("3 lbs");
  });

  // Phase 4 T13: the note is the amount alone. Where the item is bought is its own setting, shown as a label.
  it("leaves a recipe's stored best store out of the task's note", async () => {
    const recipe = await createRecipe({
      name: "Chicken bake",
      servings: 4,
      instructions: ["Bake"],
      ingredients: [{ name: "Chicken thighs", quantity: "2 lb", storeQuantity: "2 lbs" }],
    });
    await recipesCollection().updateOne(
      { _id: new ObjectId(recipe.id) },
      { $set: { "ingredients.0.bestStore": "Aldi" } },
    );
    await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 4 });

    const todos = (await generate()).json<GenerateShoppingListResponse>().todos;
    expect(todos.map((todo) => todo.notes)).toEqual(["2 lbs"]);
  });

  it("rewrites a note written with a store when the list is generated again", async () => {
    const recipe = await createRecipe({
      name: "Chicken bake",
      servings: 4,
      instructions: ["Bake"],
      ingredients: [{ name: "Chicken thighs", quantity: "2 lb", storeQuantity: "2 lbs" }],
    });
    await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 4 });
    const [first] = (await generate()).json<GenerateShoppingListResponse>().todos;
    // As a list generated before T13 left it.
    await todosCollection().updateOne({ _id: new ObjectId(first.id) }, { $set: { notes: "2 lbs · Aldi" } });

    const todos = (await generate()).json<GenerateShoppingListResponse>().todos;
    expect(todos.map((todo) => [todo.id, todo.notes])).toEqual([[first.id, "2 lbs"]]);
  });

  it("excludes entries with include=false from generation", async () => {
    const recipe = await createRecipe({
      name: "Chicken bake",
      servings: 4,
      instructions: ["Bake"],
      ingredients: [{ name: "Chicken thighs", quantity: "2 lb", storeQuantity: "2 lbs" }],
    });
    const entry = (
      await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 6 })
    ).json<MealPlanEntry>();
    await app.inject({
      method: "PATCH",
      headers: originHeaders,
      url: `/api/meal-plans/${entry.id}`,
      cookies,
      payload: { include: false },
    });

    const response = await generate();
    expect(response.json<GenerateShoppingListResponse>().todos).toHaveLength(0);
  });

  it("merges a shared ingredient across recipes into one task", async () => {
    const a = await createRecipe({
      name: "Stir fry",
      servings: 2,
      instructions: ["Fry"],
      ingredients: [{ name: "Onion", quantity: "1 each", storeQuantity: "1 each" }],
    });
    const b = await createRecipe({
      name: "Chili",
      servings: 2,
      instructions: ["Stew"],
      ingredients: [{ name: "onion", quantity: "2 each", storeQuantity: "2 each" }],
    });
    await addEntry({ recipeId: a.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 2 });
    await addEntry({ recipeId: b.id, weekOf: WEEK_OF, dayOfWeek: "tuesday", slot: "dinner", servingsPlanned: 2 });

    const todos = (await generate()).json<GenerateShoppingListResponse>().todos;
    const onion = todos.filter((todo: { title: string }) => todo.title.toLowerCase() === "onion");
    expect(onion).toHaveLength(1);
    expect(onion[0].notes).toBe("3 each");
  });

  it("does not over-count whole packages split across recipes (packaging edge case)", async () => {
    // Each recipe needs half a bag of tortillas for the planned servings.
    const a = await createRecipe({
      name: "Tacos",
      servings: 4,
      instructions: ["Assemble"],
      ingredients: [{ name: "Tortillas", quantity: "8 each", storeQuantity: "1 bag" }],
    });
    const b = await createRecipe({
      name: "Quesadillas",
      servings: 4,
      instructions: ["Grill"],
      ingredients: [{ name: "Tortillas", quantity: "8 each", storeQuantity: "1 bag" }],
    });
    await addEntry({ recipeId: a.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "lunch", servingsPlanned: 2 });
    await addEntry({ recipeId: b.id, weekOf: WEEK_OF, dayOfWeek: "tuesday", slot: "dinner", servingsPlanned: 2 });

    const todos = (await generate()).json<GenerateShoppingListResponse>().todos;
    const tortillas = todos.filter((todo: { title: string }) => todo.title.toLowerCase() === "tortillas");
    expect(tortillas).toHaveLength(1);
    expect(tortillas[0].notes).toBe("1 bag"); // 0.5 + 0.5 = 1 bag, NOT 2
  });

  it("excludes an ignored ingredient from generation", async () => {
    const recipe = await createRecipe({
      name: "Chili",
      servings: 4,
      instructions: ["Simmer"],
      ingredients: [
        { name: "Ground beef", quantity: "1 lb", storeQuantity: "1 lb" },
        { name: "Chili powder", quantity: "2 tbsp", storeQuantity: "1 jar", bulk: true },
      ],
    });
    await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 4 });

    const response = await app.inject({
      method: "POST",
      headers: originHeaders,
      url: "/api/meal-plans/generate-shopping-list",
      cookies,
      payload: { weekOf: WEEK_OF, excludedIngredientNames: ["chili powder"] },
    });

    const titles = response.json<GenerateShoppingListResponse>().todos.map((todo: { title: string }) => todo.title);
    expect(titles).toEqual(["Ground beef"]);
  });

  it("removes a previously generated task when it's ignored on a later regenerate", async () => {
    const recipe = await createRecipe({
      name: "Chili",
      servings: 4,
      instructions: ["Simmer"],
      ingredients: [
        { name: "Ground beef", quantity: "1 lb", storeQuantity: "1 lb" },
        { name: "Chili powder", quantity: "2 tbsp", storeQuantity: "1 jar", bulk: true },
      ],
    });
    await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 4 });

    const first = await generate();
    expect(
      first
        .json<GenerateShoppingListResponse>()
        .todos.map((todo: { title: string }) => todo.title)
        .sort(),
    ).toEqual(["Chili powder", "Ground beef"]);

    const second = await app.inject({
      method: "POST",
      headers: originHeaders,
      url: "/api/meal-plans/generate-shopping-list",
      cookies,
      payload: { weekOf: WEEK_OF, excludedIngredientNames: ["chili powder"] },
    });

    expect(second.json<GenerateShoppingListResponse>().todos.map((todo: { title: string }) => todo.title)).toEqual([
      "Ground beef",
    ]);
  });

  it("applies a manual quantity override to the generated task", async () => {
    const recipe = await createRecipe({
      name: "Chili",
      servings: 4,
      instructions: ["Simmer"],
      ingredients: [{ name: "Chili powder", quantity: "2 tbsp", storeQuantity: "1 jar", bulk: true }],
    });
    await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 4 });

    const response = await app.inject({
      method: "POST",
      headers: originHeaders,
      url: "/api/meal-plans/generate-shopping-list",
      cookies,
      payload: { weekOf: WEEK_OF, ingredientQuantityOverrides: [{ name: "chili powder", quantity: "2 jars" }] },
    });

    const todo = response.json<GenerateShoppingListResponse>().todos[0];
    expect(todo.notes).toBe("2 jars");
  });

  it("generates for an ingredient named after an Object.prototype member", async () => {
    const recipe = await createRecipe({
      name: "Odd",
      servings: 1,
      instructions: ["Mix"],
      ingredients: [
        { name: "Constructor", quantity: "1", storeQuantity: "1 box" },
        { name: "toString", quantity: "1", storeQuantity: "1 box" },
        { name: "__proto__", quantity: "1", storeQuantity: "1 box" },
      ],
    });
    await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 1 });

    const response = await app.inject({
      method: "POST",
      headers: { ...originHeaders, "content-type": "application/json" },
      url: "/api/meal-plans/generate-shopping-list",
      cookies,
      // Sent as the browser sends it, so the server's JSON parser sees the
      // names. The server keys each name itself, so "__proto__" reaches its
      // override Map and finds the line keyed `proto`.
      payload: JSON.stringify({
        weekOf: WEEK_OF,
        ingredientQuantityOverrides: [
          { name: "tostring", quantity: "2 boxes" },
          { name: "__proto__", quantity: "3 boxes" },
        ],
      }),
    });

    expect(response.statusCode).toBe(200);
    const notes = response.json<GenerateShoppingListResponse>().todos.map((todo) => [todo.title, todo.notes]);
    expect(notes).toEqual([
      ["Constructor", "1 box"],
      ["__proto__", "3 boxes"],
      ["toString", "2 boxes"],
    ]);
  });

  it("rejects a quantity override too long for a task note", async () => {
    const response = await app.inject({
      method: "POST",
      headers: originHeaders,
      url: "/api/meal-plans/generate-shopping-list",
      cookies,
      payload: { weekOf: WEEK_OF, ingredientQuantityOverrides: [{ name: "milk", quantity: "9".repeat(121) }] },
    });
    expect(response.statusCode).toBe(400);
  });

  it("regenerating updates the owned task in place rather than duplicating", async () => {
    const recipe = await createRecipe({
      name: "Omelette",
      servings: 2,
      instructions: ["Cook"],
      ingredients: [{ name: "Eggs", quantity: "4 each", storeQuantity: "4 each" }],
    });
    const entry = (
      await addEntry({
        recipeId: recipe.id,
        weekOf: WEEK_OF,
        dayOfWeek: "monday",
        slot: "breakfast",
        servingsPlanned: 2,
      })
    ).json<MealPlanEntry>();

    const first = (await generate()).json<GenerateShoppingListResponse>().todos;
    expect(first).toHaveLength(1);
    expect(first[0].notes).toBe("4 each");

    // Double the planned servings and regenerate.
    await app.inject({
      method: "PATCH",
      headers: originHeaders,
      url: `/api/meal-plans/${entry.id}`,
      cookies,
      payload: { servingsPlanned: 4 },
    });
    const second = (await generate()).json<GenerateShoppingListResponse>().todos;
    expect(second).toHaveLength(1);
    expect(second[0].id).toBe(first[0].id); // same task, updated
    expect(second[0].notes).toBe("8 each");
  });
});

describe("structured grocery lines", () => {
  const chickenBake = {
    name: "Chicken bake",
    servings: 4,
    instructions: ["Bake"],
    ingredients: [{ name: "Chicken thighs", quantity: "2 lb", storeQuantity: "2 lbs" }],
  };

  async function storedTask(id: string) {
    return todosCollection().findOne({ _id: new ObjectId(id) });
  }

  function generateWith(payload: Record<string, unknown>) {
    return app.inject({
      method: "POST",
      headers: originHeaders,
      url: "/api/meal-plans/generate-shopping-list",
      cookies,
      payload: { weekOf: WEEK_OF, ...payload },
    });
  }

  it("writes shopping on each task it creates, merging spellings of one item", async () => {
    const bake = await createRecipe(chickenBake);
    const stew = await createRecipe({
      name: "Stew",
      servings: 2,
      instructions: ["Simmer"],
      ingredients: [{ name: "chicken thigh", quantity: "1 lb", storeQuantity: "1 lbs" }],
    });
    await addEntry({ recipeId: bake.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 6 });
    await addEntry({ recipeId: stew.id, weekOf: WEEK_OF, dayOfWeek: "tuesday", slot: "dinner", servingsPlanned: 2 });

    const todos = (await generate()).json<GenerateShoppingListResponse>().todos;
    expect(todos).toMatchObject([{ title: "Chicken thighs", notes: "4 lbs" }]);
    expect(todos[0]).not.toHaveProperty("shopping");
    const stored = await storedTask(todos[0].id);
    expect(stored?.shopping).toEqual({
      itemKey: "chicken thigh",
      weekIso: "2026-06-29",
      occurrenceKey: "week:2026-06-29:chicken thigh",
      quantity: { numeric: 4, unit: "lbs", packaged: false },
      quantityText: "4 lbs",
      fromRecipeIds: [new ObjectId(bake.id), new ObjectId(stew.id)],
    });
  });

  it("stores the amount the note shows, with packages rounded up", async () => {
    const recipe = await createRecipe({
      name: "Tacos",
      servings: 4,
      instructions: ["Assemble"],
      ingredients: [{ name: "Tortillas", quantity: "8 each", storeQuantity: "1 bag" }],
    });
    await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 6 });

    const [todo] = (await generate()).json<GenerateShoppingListResponse>().todos;
    expect(todo.notes).toBe("2 bag");
    expect((await storedTask(todo.id))?.shopping?.quantity).toEqual({ numeric: 2, unit: "bag", packaged: true });
  });

  it("updates shopping on the task a regenerate updates", async () => {
    const recipe = await createRecipe(chickenBake);
    const entry = (
      await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 4 })
    ).json<MealPlanEntry>();
    const [first] = (await generate()).json<GenerateShoppingListResponse>().todos;
    await app.inject({
      method: "PATCH",
      headers: originHeaders,
      url: `/api/meal-plans/${entry.id}`,
      cookies,
      payload: { servingsPlanned: 8 },
    });

    const [second] = (await generate()).json<GenerateShoppingListResponse>().todos;
    expect(second.id).toBe(first.id);
    expect((await storedTask(second.id))?.shopping).toMatchObject({
      quantity: { numeric: 4, unit: "lbs", packaged: false },
      quantityText: "4 lbs",
    });
  });

  it("parses a typed amount like a store quantity", async () => {
    const recipe = await createRecipe(chickenBake);
    await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 4 });

    const response = await generateWith({
      ingredientQuantityOverrides: [{ name: "chicken thigh", quantity: " 1 1/2 lbs " }],
    });
    const [todo] = response.json<GenerateShoppingListResponse>().todos;
    expect(todo.notes).toBe("1 1/2 lbs");
    expect((await storedTask(todo.id))?.shopping).toMatchObject({
      quantity: { numeric: 1.5, unit: "lbs", packaged: false },
      quantityText: "1 1/2 lbs",
    });
  });

  it("stores no quantity for a mixed-unit line", async () => {
    const a = await createRecipe(chickenBake);
    const b = await createRecipe({
      name: "Skewers",
      servings: 2,
      instructions: ["Grill"],
      ingredients: [{ name: "Chicken thighs", quantity: "8 oz", storeQuantity: "8 oz" }],
    });
    await addEntry({ recipeId: a.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 4 });
    await addEntry({ recipeId: b.id, weekOf: WEEK_OF, dayOfWeek: "tuesday", slot: "dinner", servingsPlanned: 2 });

    const [todo] = (await generate()).json<GenerateShoppingListResponse>().todos;
    expect(todo.notes).toBe("2 lbs + 8 oz");
    expect((await storedTask(todo.id))?.shopping).toMatchObject({ quantity: null, quantityText: "2 lbs + 8 oz" });
  });

  it("matches a task stored without shopping by its title's item key", async () => {
    const recipe = await createRecipe(chickenBake);
    await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 4 });
    const [first] = (await generate()).json<GenerateShoppingListResponse>().todos;
    // As a task generated before structured lines was stored.
    await todosCollection().updateOne(
      { _id: new ObjectId(first.id) },
      { $set: { title: "Chicken Thigh" }, $unset: { shopping: "" } },
    );

    const second = (await generate()).json<GenerateShoppingListResponse>().todos;
    expect(second.map((todo) => todo.id)).toEqual([first.id]);
    expect((await storedTask(first.id))?.shopping?.itemKey).toBe("chicken thigh");
  });

  it("removes an ignored item's task found by item key", async () => {
    const recipe = await createRecipe(chickenBake);
    await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 4 });
    const [first] = (await generate()).json<GenerateShoppingListResponse>().todos;

    const response = await generateWith({ excludedIngredientNames: ["chicken thigh"] });
    expect(response.json<GenerateShoppingListResponse>().todos).toEqual([]);
    expect(await storedTask(first.id)).toBeNull();
  });

  it("drops shopping when the task's title is edited, and keeps it for other edits", async () => {
    const recipe = await createRecipe(chickenBake);
    await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 4 });
    const [todo] = (await generate()).json<GenerateShoppingListResponse>().todos;
    function patchTodo(payload: Record<string, unknown>) {
      return app.inject({ method: "PATCH", headers: originHeaders, url: `/api/todos/${todo.id}`, cookies, payload });
    }

    expect((await patchTodo({ notes: "the big pack", isFlagged: true, title: todo.title })).statusCode).toBe(200);
    expect((await storedTask(todo.id))?.shopping?.itemKey).toBe("chicken thigh");

    expect((await patchTodo({ title: "Chicken thighs (organic)" })).statusCode).toBe(200);
    expect((await storedTask(todo.id))?.shopping).toBeNull();
  });

  it("leaves a task whose title was edited alone on regenerate, even when its item is ignored", async () => {
    const recipe = await createRecipe(chickenBake);
    await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 4 });
    const [renamed] = (await generate()).json<GenerateShoppingListResponse>().todos;
    await app.inject({
      method: "PATCH",
      headers: originHeaders,
      url: `/api/todos/${renamed.id}`,
      cookies,
      payload: { title: "Chicken thighs (organic)", notes: "my own note" },
    });

    const [line] = (await generate()).json<GenerateShoppingListResponse>().todos;
    expect(line.id).not.toBe(renamed.id);
    expect(await storedTask(renamed.id)).toMatchObject({ notes: "my own note", shopping: null });

    await generateWith({ excludedIngredientNames: ["chicken thigh"] });
    expect(await storedTask(line.id)).toBeNull();
    expect(await storedTask(renamed.id)).toMatchObject({ notes: "my own note", shopping: null });
  });

  it("stores no quantity for a typed amount that isn't one amount", async () => {
    const recipe = await createRecipe(chickenBake);
    await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 4 });

    for (const typed of ["2 lbs + 8 oz", "none", "1/0 lbs"]) {
      const response = await generateWith({
        ingredientQuantityOverrides: [{ name: "chicken thigh", quantity: typed }],
      });
      const [todo] = response.json<GenerateShoppingListResponse>().todos;
      expect(todo.notes).toBe(typed);
      expect((await storedTask(todo.id))?.shopping).toMatchObject({ quantity: null, quantityText: typed });
    }
  });

  it("stores no quantity for part of a package typed as the amount", async () => {
    const recipe = await createRecipe({
      name: "Tacos",
      servings: 4,
      instructions: ["Assemble"],
      ingredients: [{ name: "Tortillas", quantity: "8 each", storeQuantity: "1 bag" }],
    });
    await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 4 });

    const response = await generateWith({ ingredientQuantityOverrides: [{ name: "tortilla", quantity: "1/2 bag" }] });
    const [todo] = response.json<GenerateShoppingListResponse>().todos;
    expect(todo.notes).toBe("1/2 bag");
    expect((await storedTask(todo.id))?.shopping).toMatchObject({ quantity: null, quantityText: "1/2 bag" });
  });

  it("keys the names a request sends itself, so a lowercased name still applies", async () => {
    const recipe = await createRecipe(chickenBake);
    const tacos = await createRecipe({
      name: "Tacos",
      servings: 4,
      instructions: ["Assemble"],
      ingredients: [{ name: "Tortillas", quantity: "8 each", storeQuantity: "1 bag" }],
    });
    await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 4 });
    await addEntry({ recipeId: tacos.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "lunch", servingsPlanned: 4 });

    const response = await generateWith({
      excludedIngredientNames: ["chicken thighs"],
      ingredientQuantityOverrides: [{ name: "Tortillas", quantity: "3 bags" }],
    });
    expect(response.json<GenerateShoppingListResponse>().todos).toMatchObject([
      { title: "Tortillas", notes: "3 bags" },
    ]);
  });

  it("keeps one task per item when an older list made two, removing the newer", async () => {
    const recipe = await createRecipe(chickenBake);
    await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 4 });
    const [first] = (await generate()).json<GenerateShoppingListResponse>().todos;
    // As a list generated before structured lines left two spellings of one item.
    await todosCollection().updateOne({ _id: new ObjectId(first.id) }, { $unset: { shopping: "" } });
    const second = await todosCollection().insertOne({
      ...(await storedTask(first.id))!,
      _id: new ObjectId(),
      title: "chicken thigh",
      notes: "1 lbs",
      createdAt: new Date(Date.now() + 1000),
    });

    const todos = (await generate()).json<GenerateShoppingListResponse>().todos;
    expect(todos.map((todo) => [todo.id, todo.notes])).toEqual([[first.id, "2 lbs"]]);
    expect(await storedTask(second.insertedId.toHexString())).toBeNull();
  });

  it("names a line by the spelling the preview meets first, whatever order entries were added in", async () => {
    const stew = await createRecipe({
      name: "Stew",
      servings: 2,
      instructions: ["Simmer"],
      ingredients: [{ name: "chicken thigh", quantity: "1 lb", storeQuantity: "1 lbs" }],
    });
    const bake = await createRecipe(chickenBake);
    // Friday sorts before Monday as text, which is how the entries' index
    // returns them; the preview goes by the calendar.
    await addEntry({ recipeId: stew.id, weekOf: WEEK_OF, dayOfWeek: "friday", slot: "dinner", servingsPlanned: 2 });
    await addEntry({ recipeId: bake.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 4 });

    const [todo] = (await generate()).json<GenerateShoppingListResponse>().todos;
    expect(todo.title).toBe("Chicken thighs");
    expect((await storedTask(todo.id))?.shopping?.fromRecipeIds).toEqual([
      new ObjectId(bake.id),
      new ObjectId(stew.id),
    ]);
  });

  it("records the plan's Monday for a week picked on another day", async () => {
    const wednesday = "2026-07-01T00:00:00.000Z";
    const recipe = await createRecipe(chickenBake);
    await addEntry({ recipeId: recipe.id, weekOf: wednesday, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 4 });

    const response = await app.inject({
      method: "POST",
      headers: originHeaders,
      url: "/api/meal-plans/generate-shopping-list",
      cookies,
      payload: { weekOf: wednesday },
    });
    const [todo] = response.json<GenerateShoppingListResponse>().todos;
    expect((await storedTask(todo.id))?.shopping).toMatchObject({
      weekIso: "2026-06-29",
      occurrenceKey: "week:2026-06-29:chicken thigh",
    });
  });
});

describe("old and malformed stored documents", () => {
  const eggs = { name: "Eggs", quantity: "4 each", storeQuantity: "4 each" };
  const flour = { name: "Flour", quantity: "1 cup", storeQuantity: "1 bag" };

  /** An entry as stored, bypassing the request schema: `fields` override what a write sets. */
  async function insertStoredEntry(recipeId: string, fields: Record<string, unknown> = {}) {
    const now = new Date();
    await getDb()
      .collection("mealPlans")
      .insertOne({
        userId,
        recipeId: new ObjectId(recipeId),
        weekOf: new Date(WEEK_OF),
        dayOfWeek: "monday",
        slot: "dinner",
        servingsPlanned: 2,
        include: true,
        createdAt: now,
        updatedAt: now,
        ...fields,
      });
  }

  it("leaves a stored entry that fails the schema out of the plan, and lists the rest", async () => {
    const recipe = await createRecipe({ name: "Omelet", servings: 2, instructions: [], ingredients: [eggs] });
    const good = (
      await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 2 })
    ).json<MealPlanEntry>();
    await insertStoredEntry(recipe.id, { slot: "brunch" });

    const response = await app.inject({ method: "GET", url: "/api/meal-plans", cookies });
    expect(response.statusCode).toBe(200);
    expect(response.json<ListMealPlanEntriesResponse>().entries.map((entry) => entry.id)).toEqual([good.id]);
  });

  it("generates from the recipes and entries the lists show, leaving out ones that fail the schema", async () => {
    const good = await createRecipe({ name: "Omelet", servings: 2, instructions: [], ingredients: [eggs] });
    const broken = await createRecipe({ name: "Bread", servings: 2, instructions: [], ingredients: [flour] });
    await recipesCollection().updateOne({ _id: new ObjectId(broken.id) }, { $set: { servings: 0 } });
    await insertStoredEntry(good.id);
    await insertStoredEntry(good.id, { dayOfWeek: "tuesday", servingsPlanned: undefined });
    await insertStoredEntry(broken.id);

    const response = await generate();
    expect(response.statusCode).toBe(200);
    expect(response.json<GenerateShoppingListResponse>().todos).toMatchObject([{ title: "Eggs", notes: "4 each" }]);
  });

  it("generates from a recipe whose ingredients were stored without bulk", async () => {
    const recipe = await createRecipe({ name: "Omelet", servings: 2, instructions: [], ingredients: [eggs] });
    await recipesCollection().updateOne({ _id: new ObjectId(recipe.id) }, { $unset: { "ingredients.$[].bulk": "" } });
    await insertStoredEntry(recipe.id);

    const response = await generate();
    expect(response.statusCode).toBe(200);
    expect(response.json<GenerateShoppingListResponse>().todos).toMatchObject([{ title: "Eggs" }]);
  });
});
