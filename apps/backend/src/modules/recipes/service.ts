import { randomUUID } from "node:crypto";

import { ObjectId } from "mongodb";

import {
  servingsCeiling,
  servingsCeilingMessage,
  type CreateRecipeRequest,
  type IngredientInput,
  type Recipe,
  type UpdateRecipeRequest,
} from "@todo-app/shared";

import type { FastifyBaseLogger } from "fastify";

import {
  mealIdeaBatchesCollection,
  mealPlansCollection,
  recipesCollection,
  type IngredientDocument,
  type RecipeDocument,
} from "../../db/collections";
import { refuseField, type FieldRefusal } from "../../lib/http";
import { mapStored, type OnSkipped } from "../../lib/stored-documents";
import { wouldExceedLimit } from "../../lib/user-limits";
import { cuisineInputHash } from "./cuisine";
import { mapRecipe, withRecipeDefaults } from "./mapper";

function buildIngredients(recipeId: string, ingredients: IngredientInput[]): IngredientDocument[] {
  return ingredients.map((ingredient) => ({
    id: randomUUID(),
    recipeId,
    name: ingredient.name,
    quantity: ingredient.quantity,
    storeQuantity: ingredient.storeQuantity,
    bulk: ingredient.bulk ?? false,
  }));
}

/** The user's recipes, newest first; none is an empty list. A stored recipe that fails the schema is left out. */
export async function listRecipes(userId: ObjectId, onSkipped: OnSkipped): Promise<Recipe[]> {
  const stored = await recipesCollection().find({ userId }).sort({ createdAt: -1 }).toArray();
  return mapStored("recipe", stored, mapRecipe, onSkipped);
}

/**
 * Saves a new recipe. One saved from a meal idea (`fromIdea`, Phase 6 T6)
 * must name an idea in one of the user's batches, checked before the record
 * limit; once the recipe is saved, the idea records it. That last write
 * failing is logged on `log`, and the recipe stands. An idea saved again
 * makes another recipe, which counts as any recipe the user saves; the idea
 * keeps its first, until that one is deleted.
 */
export async function createRecipe(
  userId: ObjectId,
  input: CreateRecipeRequest,
  log?: Pick<FastifyBaseLogger, "warn">,
): Promise<Recipe | "limit-reached" | "idea-not-found"> {
  const { fromIdea } = input;
  const batchId = fromIdea ? new ObjectId(fromIdea.batchId) : null;
  let idea: { cuisine: string | null; taggedHash: string } | null = null;
  if (fromIdea && batchId) {
    const batch = await mealIdeaBatchesCollection().findOne(
      { _id: batchId, userId, "ideas.id": fromIdea.ideaId },
      { projection: { "ideas.$": 1 } },
    );
    if (!batch) return "idea-not-found";
    const found = batch.ideas[0];
    if (found) {
      idea = {
        cuisine: found.cuisine ?? null,
        taggedHash: cuisineInputHash({ name: found.title, ingredients: found.ingredients }),
      };
    }
  }
  if (await wouldExceedLimit(userId, "recipes")) {
    return "limit-reached";
  }

  const now = new Date();
  const recipeId = new ObjectId();
  const hash = cuisineInputHash(input);
  const keepsIdeaCuisine = idea !== null && idea.cuisine !== null && input.cuisine === idea.cuisine;
  const doc: RecipeDocument = {
    _id: recipeId,
    userId,
    name: input.name,
    servings: input.servings,
    instructions: input.instructions,
    ingredients: buildIngredients(recipeId.toHexString(), input.ingredients),
    slot: input.slot ?? null,
    // A cuisine sent is the user's choice, none included; absent, the model is asked once the save has answered.
    // Saved from an idea with the idea's own cuisine (T8's editor sends it as shown), it's the model's tag, of
    // the idea's name and ingredients: the tagger leaves it while the recipe still has them, and asks again if
    // they were edited before saving. A cuisine the user changed is still theirs.
    cuisine: input.cuisine ?? null,
    cuisineSource: keepsIdeaCuisine ? "model" : input.cuisine !== undefined ? "user" : null,
    cuisineInputHash: hash,
    cuisineTaggedHash: keepsIdeaCuisine ? idea!.taggedHash : null,
    createdAt: now,
    updatedAt: now,
  };

  await recipesCollection().insertOne(doc);
  if (fromIdea && batchId) {
    try {
      await mealIdeaBatchesCollection().updateOne(
        { _id: batchId, userId, ideas: { $elemMatch: { id: fromIdea.ideaId, savedRecipeId: null } } },
        { $set: { "ideas.$.savedRecipeId": recipeId } },
      );
    } catch (error) {
      log?.warn({ err: error }, "A recipe saved from a meal idea couldn't be recorded on the idea");
    }
  }
  return mapRecipe(doc);
}

/**
 * Null when the recipe does not exist or belongs to another user. The result
 * is checked against the schema before anything is written, so an update that
 * leaves a malformed stored recipe still malformed throws without saving.
 * Servings may go up to servingsCeiling: a recipe saved with more than the
 * cap keeps its count through any edit, and can lower it.
 */
export async function updateRecipe(
  userId: ObjectId,
  id: ObjectId,
  input: UpdateRecipeRequest,
): Promise<Recipe | FieldRefusal | null> {
  const found = await recipesCollection().findOne({ _id: id, userId });
  if (!found) {
    return null;
  }
  const existing = withRecipeDefaults(found);
  const ceiling = servingsCeiling(existing.servings);
  if (input.servings !== undefined && input.servings > ceiling) {
    return refuseField("servings", servingsCeilingMessage(ceiling));
  }

  const name = input.name ?? existing.name;
  const ingredients = input.ingredients ? buildIngredients(id.toHexString(), input.ingredients) : existing.ingredients;
  const next = {
    name,
    servings: input.servings ?? existing.servings,
    instructions: input.instructions ?? existing.instructions,
    ingredients,
    slot: input.slot !== undefined ? input.slot : existing.slot,
    // A cuisine sent is the user's choice, none included, and the model leaves it from then on.
    ...(input.cuisine !== undefined ? { cuisine: input.cuisine, cuisineSource: "user" as const } : {}),
    // Which version the model's tag must be for; a tag of an earlier one is no longer written (cuisine.ts).
    cuisineInputHash: cuisineInputHash({ name, ingredients }),
    updatedAt: new Date(),
  };

  const updated = mapRecipe({ ...existing, ...next });
  // Failed tags were of the version before, so a new one is asked about straight away.
  const newVersion = next.cuisineInputHash !== existing.cuisineInputHash;
  await recipesCollection().updateOne(
    { _id: existing._id, userId },
    { $set: next, ...(newVersion ? { $unset: { cuisineFailures: "", cuisineRetryAt: "" } } : {}) },
  );
  return updated;
}

/**
 * Deletes the user's recipe and every meal-plan entry that uses it, and
 * forgets it on a meal idea it was saved from, so the idea no longer counts
 * as saved (a taste signal, and "Saved as a recipe" in the ideas' prompt).
 * Recipe first, then its entries: an entry written concurrently relies on
 * this order (see dropEntryIfRecipeGone). False if they don't own one with
 * this id.
 */
export async function deleteRecipe(userId: ObjectId, id: ObjectId): Promise<boolean> {
  const result = await recipesCollection().deleteOne({ _id: id, userId });
  if (result.deletedCount === 0) {
    return false;
  }
  await mealPlansCollection().deleteMany({ userId, recipeId: id });
  await mealIdeaBatchesCollection().updateMany(
    { userId, "ideas.savedRecipeId": id },
    { $set: { "ideas.$[saved].savedRecipeId": null } },
    { arrayFilters: [{ "saved.savedRecipeId": id }] },
  );
  return true;
}
