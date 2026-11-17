import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { ListRecipesResponse, Recipe } from "@todo-app/shared";

import { createUserSession, originHeaders, resetDb, startTestServer, stopTestServer } from "./helpers/server";

let app: FastifyInstance;
let cookies: Record<string, string>;

function recipePayload(overrides: Record<string, unknown> = {}) {
  return {
    name: "Tacos",
    servings: 4,
    instructions: ["Brown the beef", "Warm the tortillas"],
    ingredients: [
      { name: "Ground beef", quantity: "1 lb", bestStore: "Kroger", storeQuantity: "1 lb" },
      { name: "Tortillas", quantity: "8 each", bestStore: null, storeQuantity: "1 bag" },
    ],
    ...overrides,
  };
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
        ingredients: [{ name: "Cheese", quantity: "2 cups", bestStore: null, storeQuantity: "8 oz" }],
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
