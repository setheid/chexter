import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ObjectId } from "mongodb";

import {
  createMealPlanEntryRequestSchema,
  generateShoppingListRequestSchema,
  generateShoppingListResponseSchema,
  listMealPlanEntriesResponseSchema,
  mealPlanEntrySchema,
  updateMealPlanEntryRequestSchema,
} from "@todo-app/shared";

import { mealPlansCollection, recipesCollection, type MealPlanEntryDocument } from "../../db/collections";
import { parseInput } from "../../lib/http";
import { getSession } from "../auth/session";
import { generateShoppingListForWeek } from "./service";

async function requireSession(request: FastifyRequest, reply: FastifyReply) {
  const session = await getSession(request);
  if (!session) {
    reply.code(401).send({ message: "Unauthorized" });
    return null;
  }

  return session;
}

function mapEntry(entry: MealPlanEntryDocument) {
  return mealPlanEntrySchema.parse({
    id: entry._id!.toHexString(),
    recipeId: entry.recipeId.toHexString(),
    weekOf: entry.weekOf.toISOString(),
    dayOfWeek: entry.dayOfWeek,
    slot: entry.slot,
    servingsPlanned: entry.servingsPlanned,
    include: entry.include,
    createdAt: entry.createdAt.toISOString(),
    updatedAt: entry.updatedAt.toISOString(),
  });
}

export async function registerMealPlanRoutes(app: FastifyInstance): Promise<void> {
  app.get("/", async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) {
      return;
    }

    const entries = await mealPlansCollection().find().sort({ weekOf: 1, dayOfWeek: 1, createdAt: 1 }).toArray();
    reply.send(listMealPlanEntriesResponseSchema.parse({ entries: entries.map(mapEntry) }));
  });

  app.post("/", async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) {
      return;
    }

    const body = parseInput(reply, createMealPlanEntryRequestSchema, request.body);
    if (!body) {
      return;
    }

    const recipe = await recipesCollection().findOne({ _id: new ObjectId(body.recipeId) });
    if (!recipe) {
      reply.code(404).send({ message: "Recipe not found" });
      return;
    }

    const now = new Date();
    const doc: MealPlanEntryDocument = {
      recipeId: new ObjectId(body.recipeId),
      weekOf: new Date(body.weekOf),
      dayOfWeek: body.dayOfWeek,
      slot: body.slot,
      servingsPlanned: body.servingsPlanned,
      include: body.include ?? true,
      createdAt: now,
      updatedAt: now,
    };
    const result = await mealPlansCollection().insertOne(doc);

    reply.code(201).send(mapEntry({ ...doc, _id: result.insertedId }));
  });

  app.patch("/:id", async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) {
      return;
    }

    const params = request.params as { id: string };
    const body = parseInput(reply, updateMealPlanEntryRequestSchema, request.body);
    if (!body) {
      return;
    }

    const existing = await mealPlansCollection().findOne({ _id: new ObjectId(params.id) });
    if (!existing) {
      reply.code(404).send({ message: "Meal plan entry not found" });
      return;
    }

    if (body.recipeId) {
      const recipe = await recipesCollection().findOne({ _id: new ObjectId(body.recipeId) });
      if (!recipe) {
        reply.code(404).send({ message: "Recipe not found" });
        return;
      }
    }

    const next = {
      recipeId: body.recipeId ? new ObjectId(body.recipeId) : existing.recipeId,
      weekOf: body.weekOf ? new Date(body.weekOf) : existing.weekOf,
      dayOfWeek: body.dayOfWeek ?? existing.dayOfWeek,
      slot: body.slot ?? existing.slot,
      servingsPlanned: body.servingsPlanned ?? existing.servingsPlanned,
      include: body.include ?? existing.include,
      updatedAt: new Date(),
    };

    await mealPlansCollection().updateOne({ _id: existing._id }, { $set: next });
    reply.send(mapEntry({ ...existing, ...next }));
  });

  app.delete("/:id", async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) {
      return;
    }

    const params = request.params as { id: string };
    const result = await mealPlansCollection().deleteOne({ _id: new ObjectId(params.id) });
    if (!result.deletedCount) {
      reply.code(404).send({ message: "Meal plan entry not found" });
      return;
    }

    reply.code(204).send();
  });

  app.post("/generate-shopping-list", async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) {
      return;
    }

    const body = parseInput(reply, generateShoppingListRequestSchema, request.body);
    if (!body) {
      return;
    }

    const response = await generateShoppingListForWeek(body.weekOf);
    reply.send(generateShoppingListResponseSchema.parse(response));
  });
}