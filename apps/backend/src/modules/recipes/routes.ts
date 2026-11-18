import type { FastifyInstance } from "fastify";

import { createRecipeRequestSchema, listRecipesResponseSchema, updateRecipeRequestSchema } from "@todo-app/shared";

import { type IdParams, parseInput, parseObjectId, sendNotFound } from "../../lib/http";
import { requireSession, sessionUserId } from "../auth/require-session";
import { createRecipe, deleteRecipe, listRecipes, updateRecipe } from "./service";

export async function registerRecipeRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireSession);

  app.get("/", async (request, reply) => {
    return reply.send(listRecipesResponseSchema.parse({ recipes: await listRecipes(sessionUserId(request)) }));
  });

  app.post("/", async (request, reply) => {
    const body = parseInput(reply, createRecipeRequestSchema, request.body);
    if (!body) {
      return reply;
    }

    return reply.code(201).send(await createRecipe(sessionUserId(request), body));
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
