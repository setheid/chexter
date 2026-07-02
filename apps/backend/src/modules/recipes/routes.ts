import type { FastifyInstance } from "fastify";

import {
  createRecipeRequestSchema,
  listRecipesResponseSchema,
  updateRecipeRequestSchema,
} from "@todo-app/shared";

import { parseInput, parseObjectId, sendNotFound } from "../../lib/http";
import { requireSession } from "../auth/require-session";
import { createRecipe, deleteRecipe, listRecipes, updateRecipe } from "./service";

export async function registerRecipeRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireSession);

  app.get("/", async (_request, reply) => {
    reply.send(listRecipesResponseSchema.parse({ recipes: await listRecipes() }));
  });

  app.post("/", async (request, reply) => {
    const body = parseInput(reply, createRecipeRequestSchema, request.body);
    if (!body) {
      return;
    }

    reply.code(201).send(await createRecipe(body));
  });

  app.patch("/:id", async (request, reply) => {
    const id = parseObjectId(reply, (request.params as { id: string }).id);
    const body = id && parseInput(reply, updateRecipeRequestSchema, request.body);
    if (!id || !body) {
      return;
    }

    const updated = await updateRecipe(id, body);
    if (!updated) {
      sendNotFound(reply, "Recipe not found");
      return;
    }

    reply.send(updated);
  });

  app.delete("/:id", async (request, reply) => {
    const id = parseObjectId(reply, (request.params as { id: string }).id);
    if (!id) {
      return;
    }

    if (!(await deleteRecipe(id))) {
      sendNotFound(reply, "Recipe not found");
      return;
    }

    reply.code(204).send();
  });
}
