import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { authenticate, resetDb, startTestServer, stopTestServer } from "./helpers/server";

let app: FastifyInstance;
let cookies: Record<string, string>;

const WEEK_OF = "2026-06-29T00:00:00.000Z";

async function createRecipe(payload: Record<string, unknown>) {
  const response = await app.inject({ method: "POST", url: "/recipes", cookies, payload });
  if (response.statusCode !== 201) {
    throw new Error(`recipe create failed: ${response.statusCode} ${response.body}`);
  }
  return response.json();
}

async function addEntry(payload: Record<string, unknown>) {
  return app.inject({ method: "POST", url: "/meal-plans", cookies, payload });
}

async function generate(weekOf = WEEK_OF) {
  return app.inject({ method: "POST", url: "/meal-plans/generate-shopping-list", cookies, payload: { weekOf } });
}

beforeAll(async () => {
  app = await startTestServer();
});

afterAll(async () => {
  await stopTestServer();
});

beforeEach(async () => {
  await resetDb();
  cookies = await authenticate(app);
});

describe("meal-plan entry CRUD", () => {
  it("rejects unauthenticated access", async () => {
    const response = await app.inject({ method: "GET", url: "/meal-plans" });
    expect(response.statusCode).toBe(401);
  });

  it("creates an entry with a day assignment", async () => {
    const recipe = await createRecipe({
      name: "Soup",
      servings: 4,
      instructions: ["Simmer"],
      ingredients: [{ name: "Carrot", quantity: 3, unit: "each", bestStore: null, storeQuantity: "3 each" }],
    });

    const response = await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", servingsPlanned: 4 });
    expect(response.statusCode).toBe(201);
    const body = response.json();
    expect(body.recipeId).toBe(recipe.id);
    expect(body.dayOfWeek).toBe("monday");
    expect(body.servingsPlanned).toBe(4);
  });

  it("rejects an entry for a missing recipe", async () => {
    const response = await addEntry({
      recipeId: "507f1f77bcf86cd799439011",
      weekOf: WEEK_OF,
      dayOfWeek: "tuesday",
      servingsPlanned: 2,
    });
    expect(response.statusCode).toBe(404);
  });

  it("updates an entry's day and servings", async () => {
    const recipe = await createRecipe({
      name: "Pasta",
      servings: 2,
      instructions: ["Boil"],
      ingredients: [{ name: "Pasta", quantity: 1, unit: "box", bestStore: null, storeQuantity: "1 box" }],
    });
    const entry = (await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", servingsPlanned: 2 })).json();

    const response = await app.inject({
      method: "PATCH",
      url: `/meal-plans/${entry.id}`,
      cookies,
      payload: { dayOfWeek: "friday", servingsPlanned: 6 },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.dayOfWeek).toBe("friday");
    expect(body.servingsPlanned).toBe(6);
    expect(body.recipeId).toBe(recipe.id); // unchanged
  });

  it("deletes an entry", async () => {
    const recipe = await createRecipe({
      name: "Salad",
      servings: 1,
      instructions: ["Toss"],
      ingredients: [{ name: "Lettuce", quantity: 1, unit: "head", bestStore: null, storeQuantity: "1 head" }],
    });
    const entry = (await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "sunday", servingsPlanned: 1 })).json();

    const response = await app.inject({ method: "DELETE", url: `/meal-plans/${entry.id}`, cookies });
    expect(response.statusCode).toBe(204);

    const list = await app.inject({ method: "GET", url: "/meal-plans", cookies });
    expect(list.json().entries).toHaveLength(0);
  });
});

describe("generate shopping list", () => {
  it("returns an empty list (but a real groceries bucket) for a week with no entries", async () => {
    const response = await generate();
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.bucketId).toBeTruthy();
    expect(body.todos).toHaveLength(0);
  });

  it("creates grocery tasks scaled by planned servings", async () => {
    const recipe = await createRecipe({
      name: "Chicken bake",
      servings: 4,
      instructions: ["Bake"],
      ingredients: [{ name: "Chicken thighs", quantity: 2, unit: "lb", bestStore: "Kroger", storeQuantity: "2 lbs" }],
    });
    // 6 planned / 4 base = 1.5x -> "2 lbs" becomes "3 lbs".
    await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", servingsPlanned: 6 });

    const response = await generate();
    expect(response.statusCode).toBe(200);
    const todos = response.json().todos;
    expect(todos).toHaveLength(1);
    expect(todos[0].title).toBe("Chicken thighs");
    expect(todos[0].source).toBe("mealPlan");
    expect(todos[0].notes).toBe("3 lbs · Kroger");
  });

  it("merges a shared ingredient across recipes into one task", async () => {
    const a = await createRecipe({
      name: "Stir fry",
      servings: 2,
      instructions: ["Fry"],
      ingredients: [{ name: "Onion", quantity: 1, unit: "each", bestStore: "Aldi", storeQuantity: "1 each" }],
    });
    const b = await createRecipe({
      name: "Chili",
      servings: 2,
      instructions: ["Stew"],
      ingredients: [{ name: "onion", quantity: 2, unit: "each", bestStore: null, storeQuantity: "2 each" }],
    });
    await addEntry({ recipeId: a.id, weekOf: WEEK_OF, dayOfWeek: "monday", servingsPlanned: 2 });
    await addEntry({ recipeId: b.id, weekOf: WEEK_OF, dayOfWeek: "tuesday", servingsPlanned: 2 });

    const todos = (await generate()).json().todos;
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
      ingredients: [{ name: "Tortillas", quantity: 8, unit: "each", bestStore: null, storeQuantity: "1 bag" }],
    });
    const b = await createRecipe({
      name: "Quesadillas",
      servings: 4,
      instructions: ["Grill"],
      ingredients: [{ name: "Tortillas", quantity: 8, unit: "each", bestStore: null, storeQuantity: "1 bag" }],
    });
    await addEntry({ recipeId: a.id, weekOf: WEEK_OF, dayOfWeek: "monday", servingsPlanned: 2 });
    await addEntry({ recipeId: b.id, weekOf: WEEK_OF, dayOfWeek: "tuesday", servingsPlanned: 2 });

    const todos = (await generate()).json().todos;
    const tortillas = todos.filter((todo: { title: string }) => todo.title.toLowerCase() === "tortillas");
    expect(tortillas).toHaveLength(1);
    expect(tortillas[0].notes).toBe("1 bag"); // 0.5 + 0.5 = 1 bag, NOT 2
  });

  it("regenerating updates the owned task in place rather than duplicating", async () => {
    const recipe = await createRecipe({
      name: "Omelette",
      servings: 2,
      instructions: ["Cook"],
      ingredients: [{ name: "Eggs", quantity: 4, unit: "each", bestStore: null, storeQuantity: "4 each" }],
    });
    const entry = (await addEntry({ recipeId: recipe.id, weekOf: WEEK_OF, dayOfWeek: "monday", servingsPlanned: 2 })).json();

    const first = (await generate()).json().todos;
    expect(first).toHaveLength(1);
    expect(first[0].notes).toBe("4 each");

    // Double the planned servings and regenerate.
    await app.inject({ method: "PATCH", url: `/meal-plans/${entry.id}`, cookies, payload: { servingsPlanned: 4 } });
    const second = (await generate()).json().todos;
    expect(second).toHaveLength(1);
    expect(second[0].id).toBe(first[0].id); // same task, updated
    expect(second[0].notes).toBe("8 each");
  });
});
