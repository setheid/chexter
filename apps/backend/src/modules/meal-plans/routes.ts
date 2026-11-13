import type { FastifyInstance } from "fastify";

import {
  createMealPlanEntryRequestSchema,
  generateShoppingListRequestSchema,
  generateShoppingListResponseSchema,
  listMealPlanEntriesResponseSchema,
  updateMealPlanEntryRequestSchema,
} from "@todo-app/shared";

import { parseInput, parseObjectId, sendNotFound } from "../../lib/http";
import { requireSession, sessionUserId } from "../auth/require-session";
import {
  createMealPlanEntry,
  deleteMealPlanEntry,
  generateShoppingListForWeek,
  listMealPlanEntries,
  updateMealPlanEntry,
} from "./service";

export async function registerMealPlanRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("preHandler", requireSession);

  app.get("/", async (request, reply) => {
    reply.send(listMealPlanEntriesResponseSchema.parse({ entries: await listMealPlanEntries(sessionUserId(request)) }));
  });

  app.post("/", async (request, reply) => {
    const body = parseInput(reply, createMealPlanEntryRequestSchema, request.body);
    if (!body) {
      return;
    }

    const created = await createMealPlanEntry(sessionUserId(request), body);
    if (created === "recipe-not-found") {
      sendNotFound(reply, "Recipe not found");
      return;
    }

    reply.code(201).send(created);
  });

  app.patch("/:id", async (request, reply) => {
    const id = parseObjectId(reply, (request.params as { id: string }).id);
    const body = id && parseInput(reply, updateMealPlanEntryRequestSchema, request.body);
    if (!id || !body) {
      return;
    }

    const updated = await updateMealPlanEntry(sessionUserId(request), id, body);
    if (!updated) {
      sendNotFound(reply, "Meal plan entry not found");
      return;
    }
    if (updated === "recipe-not-found") {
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

    if (!(await deleteMealPlanEntry(sessionUserId(request), id))) {
      sendNotFound(reply, "Meal plan entry not found");
      return;
    }

    reply.code(204).send();
  });

  app.post("/generate-shopping-list", async (request, reply) => {
    const body = parseInput(reply, generateShoppingListRequestSchema, request.body);
    if (!body) {
      return;
    }

    const response = await generateShoppingListForWeek(
      sessionUserId(request),
      body.weekOf,
      body.excludedIngredientNames,
      body.ingredientQuantityOverrides,
    );
    reply.send(generateShoppingListResponseSchema.parse(response));
  });
}
