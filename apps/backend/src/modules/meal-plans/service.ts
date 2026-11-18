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
  userOwns,
  type MealPlanEntryDocument,
  type RecipeDocument,
} from "../../db/collections";
import { isDuplicateKeyError } from "../../lib/mongo-errors";
import { mapTodo } from "../todos/mapper";
import { dropTodosIfBucketGone } from "../todos/service";
import { mapMealPlanEntry } from "./mapper";

export async function listMealPlanEntries(userId: ObjectId): Promise<MealPlanEntry[]> {
  const entries = await mealPlansCollection()
    .find({ userId })
    .sort({ weekOf: 1, dayOfWeek: 1, createdAt: 1 })
    .toArray();
  return entries.map(mapMealPlanEntry);
}

export async function createMealPlanEntry(
  userId: ObjectId,
  input: CreateMealPlanEntryRequest,
): Promise<MealPlanEntry | "recipe-not-found"> {
  // A plan can never point at another user's recipe (generation would
  // otherwise read its ingredients).
  if (!(await userOwns(recipesCollection(), userId, input.recipeId))) {
    return "recipe-not-found";
  }

  const now = new Date();
  const doc: MealPlanEntryDocument = {
    userId,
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

/** Null when the entry does not exist or belongs to another user. */
export async function updateMealPlanEntry(
  userId: ObjectId,
  id: ObjectId,
  input: UpdateMealPlanEntryRequest,
): Promise<MealPlanEntry | "recipe-not-found" | null> {
  const existing = await mealPlansCollection().findOne({ _id: id, userId });
  if (!existing) {
    return null;
  }

  if (input.recipeId && !(await userOwns(recipesCollection(), userId, input.recipeId))) {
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

  await mealPlansCollection().updateOne({ _id: existing._id, userId }, { $set: next });
  return mapMealPlanEntry({ ...existing, ...next });
}

export async function deleteMealPlanEntry(userId: ObjectId, id: ObjectId): Promise<boolean> {
  const result = await mealPlansCollection().deleteOne({ _id: id, userId });
  return result.deletedCount > 0;
}

// Name tried when the user already has a bucket called "Groceries" that isn't
// the system one: "Groceries 2", "Groceries 3", ... Bounded so a pathological
// set of names can't loop forever.
const MAX_GROCERIES_NAME_ATTEMPTS = 20;

/** The Groceries bucket's name is returned too: the user may have renamed it. */
type GroceriesBucket = { _id: ObjectId; name: string };
function groceriesBucketName(attempt: number): string {
  return attempt === 1 ? GROCERIES_BUCKET.name : `${GROCERIES_BUCKET.name} ${attempt}`;
}

/**
 * The user's Groceries bucket: the one marked `system: "groceries"`, created
 * the first time they generate. Found by that marker only, so the user can
 * rename or retype it, and a bucket they made themselves under the same name
 * is never taken over (the new one gets the next free name instead). An
 * archived Groceries bucket is unarchived, so the list lands somewhere the
 * user can see.
 */
async function ensureGroceriesBucket(userId: ObjectId): Promise<GroceriesBucket> {
  const existing = await findGroceriesBucket(userId);
  if (existing) {
    return existing;
  }

  for (let attempt = 1; attempt <= MAX_GROCERIES_NAME_ATTEMPTS; attempt += 1) {
    const now = new Date();
    const name = groceriesBucketName(attempt);
    try {
      const result = await bucketsCollection().insertOne({
        userId,
        name,
        type: GROCERIES_BUCKET.type,
        color: GROCERIES_BUCKET.color,
        sortOrder: await bucketsCollection().countDocuments({ userId }),
        archivedAt: null,
        system: GROCERIES_BUCKET.system,
        createdAt: now,
        updatedAt: now,
      });
      return { _id: result.insertedId, name };
    } catch (error) {
      if (!isDuplicateKeyError(error)) throw error;
      // Either a concurrent generate created the Groceries bucket first
      // (userId_system_unique): use that one. Or the user has a bucket with
      // this name (userId_name_ci_unique): try the next name.
      const winner = await findGroceriesBucket(userId);
      if (winner) return winner;
    }
  }
  throw new Error("Could not find a free name for the Groceries bucket");
}

async function findGroceriesBucket(userId: ObjectId): Promise<GroceriesBucket | null> {
  const bucket = await bucketsCollection().findOne(
    { userId, system: GROCERIES_BUCKET.system },
    { projection: { _id: 1, name: 1, archivedAt: 1 } },
  );
  if (!bucket) {
    return null;
  }
  if (bucket.archivedAt !== null) {
    await bucketsCollection().updateOne(
      { _id: bucket._id, userId },
      { $set: { archivedAt: null, updatedAt: new Date() } },
    );
  }
  return { _id: bucket._id, name: bucket.name };
}

/**
 * Generation is a deliberate action (PRD §5): only entries with `include`
 * still true at the moment Generate is pressed feed the aggregation, and
 * nothing is written to the Groceries bucket until this runs.
 */
export async function generateShoppingListForWeek(
  userId: ObjectId,
  weekOfIso: string,
  excludedIngredientNames: string[] = [],
  ingredientQuantityOverrides: Record<string, string> = {},
): Promise<GenerateShoppingListResponse> {
  const weekOf = new Date(weekOfIso);
  const entries = await mealPlansCollection().find({ userId, weekOf, include: true }).toArray();
  if (!entries.length) {
    const groceriesBucket = await ensureGroceriesBucket(userId);
    return {
      bucketId: groceriesBucket._id.toHexString(),
      bucketName: groceriesBucket.name,
      todos: [],
    };
  }

  const recipeIds = Array.from(new Set(entries.map((entry) => entry.recipeId.toHexString()))).map(
    (id) => new ObjectId(id),
  );
  const recipes = await recipesCollection()
    .find({ _id: { $in: recipeIds }, userId })
    .toArray();
  const recipeMap = new Map<string, RecipeDocument>(recipes.map((recipe) => [recipe._id.toHexString(), recipe]));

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

  const groceriesBucket = await ensureGroceriesBucket(userId);
  const bucketId = groceriesBucket._id;
  const existingMealTasks = await todosCollection()
    .find({ userId, bucketId, source: "mealPlan", status: "active" })
    .toArray();
  const existingByName = new Map(existingMealTasks.map((todo) => [todo.title.trim().toLowerCase(), todo]));
  // This run's list: the tasks it updated or created, one per line.
  const listIds: ObjectId[] = [];

  // An ingredient ignored this round should disappear from the bucket, not
  // just be skipped — otherwise a task generated before it was ignored lingers.
  const excludedExistingIds = existingMealTasks
    .filter((todo) => excludedSet.has(todo.title.trim().toLowerCase()))
    .map((todo) => todo._id);
  if (excludedExistingIds.length) {
    await todosCollection().deleteMany({ _id: { $in: excludedExistingIds }, userId });
  }

  let nextPriority = await todosCollection().countDocuments({ userId });
  const now = new Date();

  for (const line of lines) {
    const existing = existingByName.get(line.normalizedName);

    if (existing) {
      await todosCollection().updateOne(
        { _id: existing._id, userId },
        {
          $set: {
            notes: line.detail,
            updatedAt: now,
            source: "mealPlan",
          },
        },
      );
      listIds.push(existing._id);
      continue;
    }

    const inserted = await todosCollection().insertOne({
      userId,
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
    listIds.push(inserted.insertedId);
    nextPriority += 1;
  }

  // The user may have deleted the bucket while we were writing into it.
  await dropTodosIfBucketGone(userId, bucketId);
  const listTodos = await todosCollection()
    .find({ _id: { $in: listIds }, userId, bucketId })
    .sort({ title: 1 })
    .toArray();

  return {
    bucketId: bucketId.toHexString(),
    bucketName: groceriesBucket.name,
    todos: listTodos.map(mapTodo),
  };
}
