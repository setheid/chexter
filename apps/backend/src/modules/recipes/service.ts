import { randomUUID } from "node:crypto";

import { ObjectId } from "mongodb";

import type { CreateRecipeRequest, IngredientInput, Recipe, UpdateRecipeRequest } from "@todo-app/shared";

import {
  mealPlansCollection,
  recipesCollection,
  type IngredientDocument,
  type RecipeDocument,
} from "../../db/collections";
import { mapStored, type OnSkipped } from "../../lib/stored-documents";
import { mapRecipe, withRecipeDefaults } from "./mapper";

function buildIngredients(recipeId: string, ingredients: IngredientInput[]): IngredientDocument[] {
  return ingredients.map((ingredient) => ({
    id: randomUUID(),
    recipeId,
    name: ingredient.name,
    quantity: ingredient.quantity,
    bestStore: ingredient.bestStore,
    storeQuantity: ingredient.storeQuantity,
    bulk: ingredient.bulk ?? false,
  }));
}

/** The user's recipes, newest first; none is an empty list. A stored recipe that fails the schema is left out. */
export async function listRecipes(userId: ObjectId, onSkipped: OnSkipped): Promise<Recipe[]> {
  const stored = await recipesCollection().find({ userId }).sort({ createdAt: -1 }).toArray();
  return mapStored("recipe", stored, mapRecipe, onSkipped);
}

export async function createRecipe(userId: ObjectId, input: CreateRecipeRequest): Promise<Recipe> {
  const now = new Date();
  const recipeId = new ObjectId();
  const doc: RecipeDocument = {
    _id: recipeId,
    userId,
    name: input.name,
    servings: input.servings,
    instructions: input.instructions,
    ingredients: buildIngredients(recipeId.toHexString(), input.ingredients),
    slot: input.slot ?? null,
    createdAt: now,
    updatedAt: now,
  };

  await recipesCollection().insertOne(doc);
  return mapRecipe(doc);
}

/**
 * Null when the recipe does not exist or belongs to another user. The result
 * is checked against the schema before anything is written, so an update that
 * leaves a malformed stored recipe still malformed throws without saving.
 */
export async function updateRecipe(userId: ObjectId, id: ObjectId, input: UpdateRecipeRequest): Promise<Recipe | null> {
  const found = await recipesCollection().findOne({ _id: id, userId });
  if (!found) {
    return null;
  }
  const existing = withRecipeDefaults(found);

  const next = {
    name: input.name ?? existing.name,
    servings: input.servings ?? existing.servings,
    instructions: input.instructions ?? existing.instructions,
    ingredients: input.ingredients ? buildIngredients(id.toHexString(), input.ingredients) : existing.ingredients,
    slot: input.slot !== undefined ? input.slot : existing.slot,
    updatedAt: new Date(),
  };

  const updated = mapRecipe({ ...existing, ...next });
  await recipesCollection().updateOne({ _id: existing._id, userId }, { $set: next });
  return updated;
}

/**
 * Deletes the user's recipe and every meal-plan entry that uses it. Recipe
 * first, then its entries: an entry written concurrently relies on this order
 * (see dropEntryIfRecipeGone). False if they don't own one with this id.
 */
export async function deleteRecipe(userId: ObjectId, id: ObjectId): Promise<boolean> {
  const result = await recipesCollection().deleteOne({ _id: id, userId });
  if (result.deletedCount === 0) {
    return false;
  }
  await mealPlansCollection().deleteMany({ userId, recipeId: id });
  return true;
}
