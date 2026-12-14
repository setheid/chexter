import type { FastifyInstance, FastifyRequest } from "fastify";
import { ObjectId } from "mongodb";

import { createRecipeRequestSchema, listRecipesResponseSchema, updateRecipeRequestSchema } from "@todo-app/shared";

import { type IdParams, parseInput, parseObjectId, sendFieldRefusal, sendNotFound } from "../../lib/http";
import { logSkipped } from "../../lib/stored-documents";
import { sendLimitReached } from "../../lib/user-limits";
import { requireSession, sessionUserId } from "../auth/require-session";
import type { CuisineTagger } from "./cuisine";
import { createRecipe, deleteRecipe, listRecipes, updateRecipe } from "./service";

export type RecipeRoutesOptions = {
  /** Tags a saved recipe's cuisine (Phase 6 T3); null while the model is off. */
  cuisineTagger: CuisineTagger | null;
};

export async function registerRecipeRoutes(
  app: FastifyInstance,
  { cuisineTagger }: RecipeRoutesOptions,
): Promise<void> {
  app.addHook("onRequest", requireSession);

  // A saved recipe's cuisine is asked about once the save has answered, so a slow model never holds up a save.
  const tagAfterResponse = new WeakMap<FastifyRequest, ObjectId>();
  function tagCuisineOf(request: FastifyRequest, recipe: { id: string; cuisineSource: string | null }) {
    if (cuisineTagger && recipe.cuisineSource !== "user") tagAfterResponse.set(request, new ObjectId(recipe.id));
  }
  app.addHook("onResponse", async (request) => {
    const recipeId = tagAfterResponse.get(request);
    if (recipeId) cuisineTagger?.schedule(sessionUserId(request), recipeId);
  });

  app.get("/", async (request, reply) => {
    const recipes = await listRecipes(sessionUserId(request), logSkipped(request));
    return reply.send(listRecipesResponseSchema.parse({ recipes }));
  });

  app.post("/", async (request, reply) => {
    const body = parseInput(reply, createRecipeRequestSchema, request.body);
    if (!body) {
      return reply;
    }

    const created = await createRecipe(sessionUserId(request), body, request.log);
    if (created === "idea-not-found") {
      return sendNotFound(reply, "Idea not found");
    }
    if (created === "limit-reached") {
      return sendLimitReached(reply, "recipes");
    }

    tagCuisineOf(request, created);
    return reply.code(201).send(created);
  });

  app.patch<{ Params: IdParams }>("/:id", async (request, reply) => {
    const id = parseObjectId(reply, request.params.id);
    const body = id && parseInput(reply, updateRecipeRequestSchema, request.body);
    if (!id || !body) {
      return reply;
    }

    const updated = await updateRecipe(sessionUserId(request), id, body);
    if (!updated) {
      return sendNotFound(reply, "Recipe not found");
    }
    if ("error" in updated) {
      return sendFieldRefusal(reply, updated);
    }

    tagCuisineOf(request, updated);
    return reply.send(updated);
  });

  app.delete<{ Params: IdParams }>("/:id", async (request, reply) => {
    const id = parseObjectId(reply, request.params.id);
    if (!id) {
      return reply;
    }

    if (!(await deleteRecipe(sessionUserId(request), id))) {
      return sendNotFound(reply, "Recipe not found");
    }

    return reply.code(204).send();
  });
}
