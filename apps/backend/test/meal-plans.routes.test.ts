import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type {
  GenerateShoppingListResponse,
  ListMealPlanEntriesResponse,
  MealPlanEntry,
  Recipe,
} from "@todo-app/shared";

import { createUserSession, originHeaders, resetDb, startTestServer, stopTestServer } from "./helpers/server";

let app: FastifyInstance;
let cookies: Record<string, string>;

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
  cookies = (await createUserSession(app)).cookies;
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
      ingredients: [{ name: "Carrot", quantity: "3 each", bestStore: null, storeQuantity: "3 each" }],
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
      ingredients: [{ name: "Carrot", quantity: "3 each", bestStore: null, storeQuantity: "3 each" }],
    });
    const response = await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", servingsPlanned: 4 });
    expect(response.statusCode).toBe(400);
  });

  it("updates an entry's day, slot, and servings", async () => {
    const recipe = await createRecipe({
      name: "Pasta",
      servings: 2,
      instructions: ["Boil"],
      ingredients: [{ name: "Pasta", quantity: "1 box", bestStore: null, storeQuantity: "1 box" }],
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
      ingredients: [{ name: "Pasta", quantity: "1 box", bestStore: null, storeQuantity: "1 box" }],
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
      ingredients: [{ name: "Lettuce", quantity: "1 head", bestStore: null, storeQuantity: "1 head" }],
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
      ingredients: [{ name: "Ground beef", quantity: "1 lb", bestStore: null, storeQuantity: "1 lb" }],
    });
    const other = await createRecipe({
      name: "Omelette",
      servings: 2,
      instructions: ["Cook"],
      ingredients: [{ name: "Eggs", quantity: "4 each", bestStore: null, storeQuantity: "4 each" }],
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
      ingredients: [{ name: "Chicken thighs", quantity: "2 lb", bestStore: "Kroger", storeQuantity: "2 lbs" }],
    });
    // 6 planned / 4 base = 1.5x -> "2 lbs" becomes "3 lbs".
    await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 6 });

    const response = await generate();
    expect(response.statusCode).toBe(200);
    const todos = response.json<GenerateShoppingListResponse>().todos;
    expect(todos).toHaveLength(1);
    expect(todos[0].title).toBe("Chicken thighs");
    expect(todos[0].source).toBe("mealPlan");
    expect(todos[0].notes).toBe("3 lbs · Kroger");
  });

  it("excludes entries with include=false from generation", async () => {
    const recipe = await createRecipe({
      name: "Chicken bake",
      servings: 4,
      instructions: ["Bake"],
      ingredients: [{ name: "Chicken thighs", quantity: "2 lb", bestStore: "Kroger", storeQuantity: "2 lbs" }],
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
      ingredients: [{ name: "Onion", quantity: "1 each", bestStore: "Aldi", storeQuantity: "1 each" }],
    });
    const b = await createRecipe({
      name: "Chili",
      servings: 2,
      instructions: ["Stew"],
      ingredients: [{ name: "onion", quantity: "2 each", bestStore: null, storeQuantity: "2 each" }],
    });
    await addEntry({ recipeId: a.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 2 });
    await addEntry({ recipeId: b.id, weekOf: WEEK_OF, dayOfWeek: "tuesday", slot: "dinner", servingsPlanned: 2 });

    const todos = (await generate()).json<GenerateShoppingListResponse>().todos;
    const onion = todos.filter((todo: { title: string }) => todo.title.toLowerCase() === "onion");
    expect(onion).toHaveLength(1);
    expect(onion[0].notes).toBe("3 each · Aldi");
  });

  it("does not over-count whole packages split across recipes (packaging edge case)", async () => {
    // Each recipe needs half a bag of tortillas for the planned servings.
    const a = await createRecipe({
      name: "Tacos",
      servings: 4,
      instructions: ["Assemble"],
      ingredients: [{ name: "Tortillas", quantity: "8 each", bestStore: null, storeQuantity: "1 bag" }],
    });
    const b = await createRecipe({
      name: "Quesadillas",
      servings: 4,
      instructions: ["Grill"],
      ingredients: [{ name: "Tortillas", quantity: "8 each", bestStore: null, storeQuantity: "1 bag" }],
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
        { name: "Ground beef", quantity: "1 lb", bestStore: null, storeQuantity: "1 lb" },
        { name: "Chili powder", quantity: "2 tbsp", bestStore: null, storeQuantity: "1 jar", bulk: true },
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
        { name: "Ground beef", quantity: "1 lb", bestStore: null, storeQuantity: "1 lb" },
        { name: "Chili powder", quantity: "2 tbsp", bestStore: null, storeQuantity: "1 jar", bulk: true },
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
      ingredients: [
        { name: "Chili powder", quantity: "2 tbsp", bestStore: "Aldi", storeQuantity: "1 jar", bulk: true },
      ],
    });
    await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", slot: "dinner", servingsPlanned: 4 });

    const response = await app.inject({
      method: "POST",
      headers: originHeaders,
      url: "/api/meal-plans/generate-shopping-list",
      cookies,
      payload: { weekOf: WEEK_OF, ingredientQuantityOverrides: { "chili powder": "2 jars" } },
    });

    const todo = response.json<GenerateShoppingListResponse>().todos[0];
    expect(todo.notes).toBe("2 jars · Aldi");
  });

  it("regenerating updates the owned task in place rather than duplicating", async () => {
    const recipe = await createRecipe({
      name: "Omelette",
      servings: 2,
      instructions: ["Cook"],
      ingredients: [{ name: "Eggs", quantity: "4 each", bestStore: null, storeQuantity: "4 each" }],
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
