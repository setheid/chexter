import type { FastifyInstance } from "fastify";
import { ObjectId } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { ListRecipesResponse, Recipe } from "@todo-app/shared";

import { recipesCollection, type RecipeDocument } from "../src/db/collections";
import { createUserSession, originHeaders, resetDb, startTestServer, stopTestServer } from "./helpers/server";

let app: FastifyInstance;
let cookies: Record<string, string>;
let userId: ObjectId;

function recipePayload(overrides: Record<string, unknown> = {}) {
  return {
    name: "Tacos",
    servings: 4,
    instructions: ["Brown the beef", "Warm the tortillas"],
    ingredients: [
      { name: "Ground beef", quantity: "1 lb", storeQuantity: "1 lb" },
      { name: "Tortillas", quantity: "8 each", storeQuantity: "1 bag" },
    ],
    ...overrides,
  };
}

/** A recipe document as stored, before any defaults: `fields` override or remove (undefined) what a write sets. */
async function insertStoredRecipe(fields: Record<string, unknown> = {}): Promise<ObjectId> {
  const _id = new ObjectId();
  const now = new Date();
  const doc: Record<string, unknown> = {
    _id,
    userId,
    name: "Stored recipe",
    servings: 2,
    instructions: ["Cook it"],
    ingredients: [
      {
        id: "i-1",
        recipeId: _id.toHexString(),
        name: "Rice",
        quantity: "1 cup",
        storeQuantity: "1 bag",
        bulk: false,
      },
    ],
    slot: null,
    createdAt: now,
    updatedAt: now,
    ...fields,
  };
  for (const key of Object.keys(doc)) {
    if (doc[key] === undefined) {
      delete doc[key];
    }
  }
  await recipesCollection().insertOne(doc as RecipeDocument);
  return _id;
}

async function listRecipes(): Promise<{ statusCode: number; recipes: Recipe[] }> {
  const response = await app.inject({ method: "GET", url: "/api/recipes", cookies });
  return { statusCode: response.statusCode, recipes: response.json<ListRecipesResponse>().recipes };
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

describe("recipes routes", () => {
  it("rejects unauthenticated access", async () => {
    const response = await app.inject({ method: "GET", url: "/api/recipes" });
    expect(response.statusCode).toBe(401);
  });

  it("creates a recipe and assigns ingredient ids", async () => {
    const response = await app.inject({
      method: "POST",
      headers: originHeaders,
      url: "/api/recipes",
      cookies,
      payload: recipePayload(),
    });
    expect(response.statusCode).toBe(201);

    const body = response.json<Recipe>();
    expect(body.name).toBe("Tacos");
    expect(body.servings).toBe(4);
    expect(body.slot).toBeNull();
    expect(body.color).toMatch(/^#[0-9A-F]{6}$/i);
    expect(body.ingredients).toHaveLength(2);
    expect(body.ingredients[0].id).toBeTruthy();
    expect(body.ingredients[0].recipeId).toBe(body.id);
  });

  it("assigns the same color to the same recipe across requests", async () => {
    const created = (
      await app.inject({
        method: "POST",
        headers: originHeaders,
        url: "/api/recipes",
        cookies,
        payload: recipePayload(),
      })
    ).json<Recipe>();
    const fetched = (await app.inject({ method: "GET", url: "/api/recipes", cookies })).json<ListRecipesResponse>()
      .recipes[0];
    expect(fetched.color).toBe(created.color);
  });

  it("accepts a suggested meal slot", async () => {
    const response = await app.inject({
      method: "POST",
      headers: originHeaders,
      url: "/api/recipes",
      cookies,
      payload: recipePayload({ slot: "dinner" }),
    });
    expect(response.statusCode).toBe(201);
    expect(response.json<Recipe>().slot).toBe("dinner");
  });

  it("accepts a side or a dessert, and keeps it", async () => {
    for (const slot of ["side", "dessert"] as const) {
      const created = await app.inject({
        method: "POST",
        headers: originHeaders,
        url: "/api/recipes",
        cookies,
        payload: recipePayload({ name: `A ${slot}`, slot }),
      });
      expect(created.statusCode).toBe(201);
      expect(created.json<Recipe>().slot).toBe(slot);
    }
    const listed = (await app.inject({ method: "GET", url: "/api/recipes", cookies })).json<{ recipes: Recipe[] }>();
    expect(listed.recipes.map((recipe) => recipe.slot).sort()).toEqual(["dessert", "side"]);
  });

  it("rejects invalid recipe payloads", async () => {
    const response = await app.inject({
      method: "POST",
      headers: originHeaders,
      url: "/api/recipes",
      cookies,
      payload: recipePayload({ servings: 0 }),
    });
    expect(response.statusCode).toBe(400);
  });

  it("lists no recipes as an empty list", async () => {
    expect(await listRecipes()).toEqual({ statusCode: 200, recipes: [] });
  });

  it("lists a recipe stored without ingredient bulk or slot, with their defaults", async () => {
    const id = await insertStoredRecipe({
      slot: undefined,
      ingredients: [{ id: "i-1", recipeId: "x", name: "Rice", quantity: "1 cup", storeQuantity: "1 bag" }],
    });

    const { statusCode, recipes } = await listRecipes();
    expect(statusCode).toBe(200);
    expect(recipes.map((recipe) => recipe.id)).toEqual([id.toHexString()]);
    expect(recipes[0].slot).toBeNull();
    expect(recipes[0].ingredients[0].bulk).toBe(false);
  });

  // Phase 4 T13: where an item is bought is the item's own setting, not the recipe's.
  it("lists a recipe stored with a best store without it, and leaves the stored value in place", async () => {
    const id = await insertStoredRecipe({
      ingredients: [
        { id: "i-1", recipeId: "x", name: "Rice", quantity: "1 cup", bestStore: "Aldi", storeQuantity: "1 bag" },
      ],
    });

    const { statusCode, recipes } = await listRecipes();
    expect(statusCode).toBe(200);
    expect(recipes[0].ingredients[0]).toEqual({
      id: "i-1",
      recipeId: id.toHexString(),
      name: "Rice",
      quantity: "1 cup",
      storeQuantity: "1 bag",
      bulk: false,
    });
    expect((await recipesCollection().findOne({ _id: id }))?.ingredients[0].bestStore).toBe("Aldi");
  });

  it("accepts a best store from a page open across the deploy, and doesn't store it", async () => {
    const payload = recipePayload({
      ingredients: [{ name: "Ground beef", quantity: "1 lb", bestStore: "Kroger", storeQuantity: "1 lb" }],
    });
    const response = await app.inject({
      method: "POST",
      headers: originHeaders,
      url: "/api/recipes",
      cookies,
      payload,
    });

    expect(response.statusCode).toBe(201);
    expect(response.json<Recipe>().ingredients[0]).not.toHaveProperty("bestStore");
    const stored = await recipesCollection().findOne({ userId });
    expect(stored?.ingredients[0]).not.toHaveProperty("bestStore");
  });

  it("leaves a stored recipe that fails the schema out of the list, and lists the rest", async () => {
    await insertStoredRecipe({ name: "Broken", servings: 0 });
    const good = await insertStoredRecipe({ name: "Good" });

    const { statusCode, recipes } = await listRecipes();
    expect(statusCode).toBe(200);
    expect(recipes.map((recipe) => recipe.id)).toEqual([good.toHexString()]);
  });

  it("updates a recipe stored without slot", async () => {
    const id = await insertStoredRecipe({ slot: undefined });
    const response = await app.inject({
      method: "PATCH",
      headers: originHeaders,
      url: `/api/recipes/${id.toHexString()}`,
      cookies,
      payload: { name: "Renamed" },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json<Recipe>().slot).toBeNull();
  });

  it("saves nothing when an update leaves a stored recipe failing the schema", async () => {
    const id = await insertStoredRecipe({ name: "Broken", servings: 0 });
    const patch = (payload: Record<string, unknown>) =>
      app.inject({
        method: "PATCH",
        headers: originHeaders,
        url: `/api/recipes/${id.toHexString()}`,
        cookies,
        payload,
      });

    expect((await patch({ name: "Renamed" })).statusCode).toBe(500);
    expect((await recipesCollection().findOne({ _id: id }))?.name).toBe("Broken");

    // An update that fixes it saves, and the recipe lists again.
    const fixed = await patch({ servings: 2 });
    expect(fixed.statusCode).toBe(200);
    expect((await listRecipes()).recipes.map((recipe) => recipe.id)).toEqual([id.toHexString()]);
  });

  it("lists recipes newest first", async () => {
    await app.inject({
      method: "POST",
      headers: originHeaders,
      url: "/api/recipes",
      cookies,
      payload: recipePayload({ name: "First" }),
    });
    await app.inject({
      method: "POST",
      headers: originHeaders,
      url: "/api/recipes",
      cookies,
      payload: recipePayload({ name: "Second" }),
    });

    const response = await app.inject({ method: "GET", url: "/api/recipes", cookies });
    expect(response.statusCode).toBe(200);
    const names = response.json<ListRecipesResponse>().recipes.map((recipe: { name: string }) => recipe.name);
    expect(names).toEqual(["Second", "First"]);
  });

  it("updates a recipe and rebuilds ingredients", async () => {
    const created = (
      await app.inject({
        method: "POST",
        headers: originHeaders,
        url: "/api/recipes",
        cookies,
        payload: recipePayload(),
      })
    ).json<Recipe>();

    const response = await app.inject({
      method: "PATCH",
      headers: originHeaders,
      url: `/api/recipes/${created.id}`,
      cookies,
      payload: {
        name: "Tacos Deluxe",
        ingredients: [{ name: "Cheese", quantity: "2 cups", storeQuantity: "8 oz" }],
      },
    });

    expect(response.statusCode).toBe(200);
    const body = response.json<Recipe>();
    expect(body.name).toBe("Tacos Deluxe");
    expect(body.servings).toBe(4); // unchanged fields are preserved
    expect(body.ingredients).toHaveLength(1);
    expect(body.ingredients[0].name).toBe("Cheese");
    expect(body.ingredients[0].recipeId).toBe(created.id);
  });

  it("returns 404 when updating a missing recipe", async () => {
    const response = await app.inject({
      method: "PATCH",
      headers: originHeaders,
      url: "/api/recipes/507f1f77bcf86cd799439011",
      cookies,
      payload: { name: "Ghost" },
    });
    expect(response.statusCode).toBe(404);
  });

  it("deletes a recipe", async () => {
    const created = (
      await app.inject({
        method: "POST",
        headers: originHeaders,
        url: "/api/recipes",
        cookies,
        payload: recipePayload(),
      })
    ).json<Recipe>();

    const response = await app.inject({
      method: "DELETE",
      headers: originHeaders,
      url: `/api/recipes/${created.id}`,
      cookies,
    });
    expect(response.statusCode).toBe(204);

    const list = await app.inject({ method: "GET", url: "/api/recipes", cookies });
    expect(list.json<ListRecipesResponse>().recipes).toHaveLength(0);
  });

  it("returns 404 when deleting a missing recipe", async () => {
    const response = await app.inject({
      method: "DELETE",
      headers: originHeaders,
      url: "/api/recipes/507f1f77bcf86cd799439011",
      cookies,
    });
    expect(response.statusCode).toBe(404);
  });
});
