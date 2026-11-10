import { ObjectId } from "mongodb";

import {
  aggregateShoppingList,
  GROCERIES_BUCKET,
  ingredientLine,
  type CreateMealPlanEntryRequest,
  type GenerateShoppingListResponse,
  type MealPlanEntry,
  type ShoppingSource,
  type UpdateMealPlanEntryRequest,
} from "@todo-app/shared";

import {
  bucketsCollection,
  mealPlansCollection,
  recipesCollection,
  todosCollection,
  type MealPlanEntryDocument,
  type RecipeDocument,
} from "../../db/collections";
import { mapTodo } from "../todos/mapper";
import { mapMealPlanEntry } from "./mapper";

async function recipeExists(recipeId: string): Promise<boolean> {
  if (!ObjectId.isValid(recipeId)) {
    return false;
  }

  return (await recipesCollection().findOne({ _id: new ObjectId(recipeId) })) !== null;
}

export async function listMealPlanEntries(): Promise<MealPlanEntry[]> {
  const entries = await mealPlansCollection().find().sort({ weekOf: 1, dayOfWeek: 1, createdAt: 1 }).toArray();
  return entries.map(mapMealPlanEntry);
}

export async function createMealPlanEntry(
  input: CreateMealPlanEntryRequest,
): Promise<MealPlanEntry | "recipe-not-found"> {
  if (!(await recipeExists(input.recipeId))) {
    return "recipe-not-found";
  }

  const now = new Date();
  const doc: MealPlanEntryDocument = {
    recipeId: new ObjectId(input.recipeId),
    weekOf: new Date(input.weekOf),
    dayOfWeek: input.dayOfWeek,
    slot: input.slot,
    servingsPlanned: input.servingsPlanned,
    include: input.include ?? true,
    createdAt: now,
    updatedAt: now,
  };

  const result = await mealPlansCollection().insertOne(doc);
  return mapMealPlanEntry({ ...doc, _id: result.insertedId });
}

export async function updateMealPlanEntry(
  id: ObjectId,
  input: UpdateMealPlanEntryRequest,
): Promise<MealPlanEntry | "recipe-not-found" | null> {
  const existing = await mealPlansCollection().findOne({ _id: id });
  if (!existing) {
    return null;
  }

  if (input.recipeId && !(await recipeExists(input.recipeId))) {
    return "recipe-not-found";
  }

  const next = {
    recipeId: input.recipeId ? new ObjectId(input.recipeId) : existing.recipeId,
    weekOf: input.weekOf ? new Date(input.weekOf) : existing.weekOf,
    dayOfWeek: input.dayOfWeek ?? existing.dayOfWeek,
    slot: input.slot ?? existing.slot,
    servingsPlanned: input.servingsPlanned ?? existing.servingsPlanned,
    include: input.include ?? existing.include,
    updatedAt: new Date(),
  };

  await mealPlansCollection().updateOne({ _id: existing._id }, { $set: next });
  return mapMealPlanEntry({ ...existing, ...next });
}

export async function deleteMealPlanEntry(id: ObjectId): Promise<boolean> {
  const result = await mealPlansCollection().deleteOne({ _id: id });
  return result.deletedCount > 0;
}

async function ensureGroceriesBucket() {
  const existing = await bucketsCollection().findOne({
    name: GROCERIES_BUCKET.name,
    type: GROCERIES_BUCKET.type,
    archivedAt: null,
  });
  if (existing) {
    return existing;
  }

  const now = new Date();
  const doc = {
    name: GROCERIES_BUCKET.name,
    type: GROCERIES_BUCKET.type,
    color: GROCERIES_BUCKET.color,
    sortOrder: await bucketsCollection().countDocuments(),
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
  };

  const result = await bucketsCollection().insertOne(doc);
  return { ...doc, _id: result.insertedId };
}

/**
 * Generation is a deliberate action (PRD §5): only entries with `include`
 * still true at the moment Generate is pressed feed the aggregation, and
 * nothing is written to the Groceries bucket until this runs.
 */
export async function generateShoppingListForWeek(
  weekOfIso: string,
  excludedIngredientNames: string[] = [],
  ingredientQuantityOverrides: Record<string, string> = {},
): Promise<GenerateShoppingListResponse> {
  const weekOf = new Date(weekOfIso);
  const entries = await mealPlansCollection().find({ weekOf, include: true }).toArray();
  if (!entries.length) {
    const groceriesBucket = await ensureGroceriesBucket();
    return {
      bucketId: groceriesBucket._id!.toHexString(),
      todos: [],
    };
  }

  const recipeIds = Array.from(new Set(entries.map((entry) => entry.recipeId.toHexString()))).map((id) => new ObjectId(id));
  const recipes = await recipesCollection().find({ _id: { $in: recipeIds } }).toArray();
  const recipeMap = new Map<string, RecipeDocument>(recipes.map((recipe) => [recipe._id!.toHexString(), recipe]));

  const sources: ShoppingSource[] = [];
  for (const entry of entries) {
    const recipe = recipeMap.get(entry.recipeId.toHexString());
    if (!recipe) {
      continue;
    }

    sources.push({
      factor: entry.servingsPlanned / recipe.servings,
      ingredients: recipe.ingredients.map((ingredient) => ({
        name: ingredient.name,
        bestStore: ingredient.bestStore,
        storeQuantity: ingredient.storeQuantity,
        bulk: ingredient.bulk,
      })),
    });
  }

  const excludedSet = new Set(excludedIngredientNames);
  const lines = aggregateShoppingList(sources)
    .filter((line) => !excludedSet.has(line.normalizedName))
    .map((line) => {
      const override = ingredientQuantityOverrides[line.normalizedName]?.trim();
      if (!override) {
        return line;
      }
      return { ...line, display: override, detail: ingredientLine(override, line.bestStore) };
    });

  const groceriesBucket = await ensureGroceriesBucket();
  const bucketId = groceriesBucket._id!;
  const existingMealTasks = await todosCollection().find({ bucketId, source: "mealPlan", status: "active" }).toArray();
  const existingByName = new Map(existingMealTasks.map((todo) => [todo.title.trim().toLowerCase(), todo]));

  // An ingredient ignored this round should disappear from the bucket, not
  // just be skipped — otherwise a task generated before it was ignored lingers.
  const excludedExistingIds = existingMealTasks
    .filter((todo) => excludedSet.has(todo.title.trim().toLowerCase()))
    .map((todo) => todo._id!);
  if (excludedExistingIds.length) {
    await todosCollection().deleteMany({ _id: { $in: excludedExistingIds } });
  }

  let nextPriority = await todosCollection().countDocuments();
  const now = new Date();

  for (const line of lines) {
    const existing = existingByName.get(line.normalizedName);

    if (existing) {
      await todosCollection().updateOne(
        { _id: existing._id },
        {
          $set: {
            notes: line.detail,
            updatedAt: now,
            source: "mealPlan",
          },
        },
      );
      continue;
    }

    await todosCollection().insertOne({
      title: line.name,
      notes: line.detail,
      bucketId,
      status: "active",
      isFlagged: false,
      source: "mealPlan",
      dueDate: null,
      priorityOrder: nextPriority,
      completedAt: null,
      createdAt: now,
      updatedAt: now,
    });
    nextPriority += 1;
  }

  const bucketTodos = await todosCollection().find({ bucketId, source: "mealPlan" }).sort({ title: 1 }).toArray();

  return {
    bucketId: bucketId.toHexString(),
    todos: bucketTodos.map(mapTodo),
  };
}
