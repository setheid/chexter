import type { FastifyInstance } from "fastify";

import { createRecipeRequestSchema, listRecipesResponseSchema, updateRecipeRequestSchema } from "@todo-app/shared";

import { type IdParams, parseInput, parseObjectId, sendFieldRefusal, sendNotFound } from "../../lib/http";
import { logSkipped } from "../../lib/stored-documents";
import { sendLimitReached } from "../../lib/user-limits";
import { requireSession, sessionUserId } from "../auth/require-session";
import { createRecipe, deleteRecipe, listRecipes, updateRecipe } from "./service";

export async function registerRecipeRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("onRequest", requireSession);

  app.get("/", async (request, reply) => {
    const recipes = await listRecipes(sessionUserId(request), logSkipped(request));
    return reply.send(listRecipesResponseSchema.parse({ recipes }));
  });

  app.post("/", async (request, reply) => {
    const body = parseInput(reply, createRecipeRequestSchema, request.body);
    if (!body) {
      return reply;
    }

    const created = await createRecipe(sessionUserId(request), body);
    if (created === "limit-reached") {
      return sendLimitReached(reply, "recipes");
    }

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
