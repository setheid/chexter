import { randomUUID } from "node:crypto";

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ObjectId } from "mongodb";

import {
  colorForRecipeId,
  createRecipeRequestSchema,
  listRecipesResponseSchema,
  recipeSchema,
  updateRecipeRequestSchema,
} from "@todo-app/shared";

import { parseInput } from "../../lib/http";
import { recipesCollection, type IngredientDocument, type RecipeDocument } from "../../db/collections";
import { getSession } from "../auth/session";

async function requireSession(request: FastifyRequest, reply: FastifyReply) {
  const session = await getSession(request);
  if (!session) {
    reply.code(401).send({ message: "Unauthorized" });
    return null;
  }

  return session;
}

function mapRecipe(recipe: RecipeDocument) {
  const recipeId = recipe._id!.toHexString();
  return recipeSchema.parse({
    id: recipeId,
    name: recipe.name,
    servings: recipe.servings,
    instructions: recipe.instructions,
    ingredients: recipe.ingredients.map((ingredient) => ({
      ...ingredient,
      recipeId,
    })),
    slot: recipe.slot ?? null,
    color: colorForRecipeId(recipeId),
    createdAt: recipe.createdAt.toISOString(),
    updatedAt: recipe.updatedAt.toISOString(),
  });
}

function buildIngredients(recipeId: string, ingredients: Array<Omit<IngredientDocument, "id" | "recipeId">>): IngredientDocument[] {
  return ingredients.map((ingredient) => ({
    id: randomUUID(),
    recipeId,
    name: ingredient.name,
    quantity: ingredient.quantity,
    bestStore: ingredient.bestStore,
    storeQuantity: ingredient.storeQuantity,
  }));
}

export async function registerRecipeRoutes(app: FastifyInstance): Promise<void> {
  app.get("/", async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) {
      return;
    }

    const recipes = await recipesCollection().find().sort({ createdAt: -1 }).toArray();
    reply.send(listRecipesResponseSchema.parse({ recipes: recipes.map(mapRecipe) }));
  });

  app.post("/", async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) {
      return;
    }

    const body = parseInput(reply, createRecipeRequestSchema, request.body);
    if (!body) {
      return;
    }

    const now = new Date();
    const recipeId = new ObjectId();
    const ingredients = buildIngredients(recipeId.toHexString(), body.ingredients);

    await recipesCollection().insertOne({
      _id: recipeId,
      name: body.name,
      servings: body.servings,
      instructions: body.instructions,
      ingredients,
      slot: body.slot ?? null,
      createdAt: now,
      updatedAt: now,
    });

    reply.code(201).send(
      mapRecipe({
        _id: recipeId,
        name: body.name,
        servings: body.servings,
        instructions: body.instructions,
        ingredients,
        slot: body.slot ?? null,
        createdAt: now,
        updatedAt: now,
      }),
    );
  });

  app.patch("/:id", async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) {
      return;
    }

    const params = request.params as { id: string };
    const body = parseInput(reply, updateRecipeRequestSchema, request.body);
    if (!body) {
      return;
    }

    const existing = await recipesCollection().findOne({ _id: new ObjectId(params.id) });
    if (!existing) {
      reply.code(404).send({ message: "Recipe not found" });
      return;
    }

    const recipeId = existing._id!.toHexString();
    const next = {
      name: body.name ?? existing.name,
      servings: body.servings ?? existing.servings,
      instructions: body.instructions ?? existing.instructions,
      ingredients: body.ingredients ? buildIngredients(recipeId, body.ingredients) : existing.ingredients,
      slot: body.slot !== undefined ? body.slot : existing.slot,
      updatedAt: new Date(),
    };

    await recipesCollection().updateOne({ _id: existing._id }, { $set: next });
    reply.send(mapRecipe({ ...existing, ...next }));
  });

  app.delete("/:id", async (request, reply) => {
    const session = await requireSession(request, reply);
    if (!session) {
      return;
    }

    const params = request.params as { id: string };
    const result = await recipesCollection().deleteOne({ _id: new ObjectId(params.id) });
    if (!result.deletedCount) {
      reply.code(404).send({ message: "Recipe not found" });
      return;
    }

    reply.code(204).send();
  });
}