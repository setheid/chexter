import type { FastifyInstance } from "fastify";

import {
  createRecipeRequestSchema,
  listRecipesResponseSchema,
  updateRecipeRequestSchema,
} from "@todo-app/shared";

import { parseInput, parseObjectId, sendNotFound } from "../../lib/http";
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

  app.patch("/:id", async (request, reply) => {
    const id = parseObjectId(reply, (request.params as { id: string }).id);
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

  app.delete("/:id", async (request, reply) => {
    const id = parseObjectId(reply, (request.params as { id: string }).id);
    if (!id) {
      return reply;
    }

    if (!(await deleteRecipe(sessionUserId(request), id))) {
      return sendNotFound(reply, "Recipe not found");
    }

    return reply.code(204).send();
  });
}
