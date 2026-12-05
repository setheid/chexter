import type { FastifyInstance } from "fastify";

import {
  createMealPlanEntryRequestSchema,
  generateShoppingListRequestSchema,
  generateShoppingListResponseSchema,
  listMealPlanEntriesResponseSchema,
  updateMealPlanEntryRequestSchema,
} from "@todo-app/shared";

import { type IdParams, parseInput, parseObjectId, sendFieldRefusal, sendNotFound } from "../../lib/http";
import { logSkipped } from "../../lib/stored-documents";
import { sendLimitReached } from "../../lib/user-limits";
import { requireSession, sessionUserId } from "../auth/require-session";
import {
  createMealPlanEntry,
  deleteMealPlanEntry,
  generateShoppingListForWeek,
  listMealPlanEntries,
  updateMealPlanEntry,
} from "./service";

export async function registerMealPlanRoutes(app: FastifyInstance): Promise<void> {
  app.addHook("onRequest", requireSession);

  app.get("/", async (request, reply) => {
    return reply.send(
      listMealPlanEntriesResponseSchema.parse({
        entries: await listMealPlanEntries(sessionUserId(request), logSkipped(request)),
      }),
    );
  });

  app.post("/", async (request, reply) => {
    const body = parseInput(reply, createMealPlanEntryRequestSchema, request.body);
    if (!body) {
      return reply;
    }

    const created = await createMealPlanEntry(sessionUserId(request), body);
    if (created === "recipe-not-found") {
      return sendNotFound(reply, "Recipe not found");
    }
    if (created === "limit-reached") {
      return sendLimitReached(reply, "mealPlanEntries");
    }
    if ("error" in created) {
      return sendFieldRefusal(reply, created);
    }

    return reply.code(201).send(created);
  });

  app.patch<{ Params: IdParams }>("/:id", async (request, reply) => {
    const id = parseObjectId(reply, request.params.id);
    const body = id && parseInput(reply, updateMealPlanEntryRequestSchema, request.body);
    if (!id || !body) {
      return reply;
    }

    const updated = await updateMealPlanEntry(sessionUserId(request), id, body);
    if (!updated) {
      return sendNotFound(reply, "Meal plan entry not found");
    }
    if (updated === "recipe-not-found") {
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

    if (!(await deleteMealPlanEntry(sessionUserId(request), id))) {
      return sendNotFound(reply, "Meal plan entry not found");
    }

    return reply.code(204).send();
  });

  app.post("/generate-shopping-list", async (request, reply) => {
    const body = parseInput(reply, generateShoppingListRequestSchema, request.body);
    if (!body) {
      return reply;
    }

    const response = await generateShoppingListForWeek(
      sessionUserId(request),
      logSkipped(request),
      body.weekOf,
      body.excludedIngredientNames,
      body.ingredientQuantityOverrides,
    );
    if (response === "limit-reached") {
      return sendLimitReached(reply, "todos");
    }
    return reply.send(generateShoppingListResponseSchema.parse(response));
  });
}
