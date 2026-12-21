import { ObjectId, type AnyBulkWriteOperation, type WithId } from "mongodb";

import {
  compareMealPlanEntries,
  dueDay,
  GROCERIES_BUCKET,
  groceryItemKey,
  groceryOccurrenceKey,
  mondayOf,
  servingsCeiling,
  servingsCeilingMessage,
  type CreateMealPlanEntryRequest,
  type GenerateShoppingListResponse,
  type IngredientQuantityOverride,
  type MealPlanEntry,
  type UpdateMealPlanEntryRequest,
} from "@todo-app/shared";
import {
  aggregateShoppingList,
  parseTypedQuantity,
  renderedAmount,
  type ScaledQuantity,
  type ShoppingSource,
} from "@todo-app/shared/shopping-list";

import {
  bucketsCollection,
  mealPlansCollection,
  nextPosition,
  recipesCollection,
  previousValues,
  todosCollection,
  undoIfParentGone,
  userOwns,
  type MealPlanEntryDocument,
  type TodoDocument,
  type TodoShopping,
} from "../../db/collections";
import { refuseField, type FieldRefusal } from "../../lib/http";
import { isDuplicateKeyError } from "../../lib/mongo-errors";
import { mapStored, type OnSkipped } from "../../lib/stored-documents";
import { wouldExceedLimit } from "../../lib/user-limits";
import { mapRecipe } from "../recipes/mapper";
import { mapTodo } from "../todos/mapper";
import { dropTodosIfBucketGone } from "../todos/service";
import { mapMealPlanEntry } from "./mapper";

/** The user's plan entries. A stored entry that fails the schema is left out. */
export async function listMealPlanEntries(userId: ObjectId, onSkipped: OnSkipped): Promise<MealPlanEntry[]> {
  const entries = await mealPlansCollection()
    .find({ userId })
    .sort({ weekOf: 1, dayOfWeek: 1, createdAt: 1 })
    .toArray();
  return mapStored("meal-plan entry", entries, mapMealPlanEntry, onSkipped);
}

/**
 * Call after inserting an entry that points at `recipeId`; true if the recipe
 * turned out to be gone (or never was the user's), in which case the entry
 * has been deleted. See undoIfParentGone.
 */
async function dropEntryIfRecipeGone(userId: ObjectId, entryId: ObjectId, recipeId: ObjectId): Promise<boolean> {
  return undoIfParentGone(recipesCollection(), userId, recipeId, () =>
    mealPlansCollection().deleteOne({ _id: entryId, userId }),
  );
}

/** How many servings the user's recipe makes, or null when they have no such recipe. */
async function recipeServings(userId: ObjectId, recipeId: ObjectId): Promise<number | null> {
  const recipe = await recipesCollection().findOne({ _id: recipeId, userId }, { projection: { servings: 1 } });
  return recipe ? recipe.servings : null;
}

/** The refusal for servings past `ceiling`, on the request's field. */
function tooManyServings(ceiling: number): FieldRefusal {
  return refuseField("servingsPlanned", servingsCeilingMessage(ceiling));
}

export async function createMealPlanEntry(
  userId: ObjectId,
  input: CreateMealPlanEntryRequest,
): Promise<MealPlanEntry | "recipe-not-found" | FieldRefusal | "limit-reached"> {
  // A plan can never point at another user's recipe (generation would
  // otherwise read its ingredients). Checked here, where the recipe's
  // servings set the most the entry may plan, and again after the insert, by
  // dropEntryIfRecipeGone, which catches a recipe deleted meanwhile.
  if (!ObjectId.isValid(input.recipeId)) {
    return "recipe-not-found";
  }
  const recipeId = new ObjectId(input.recipeId);
  const servings = await recipeServings(userId, recipeId);
  if (servings === null) {
    return "recipe-not-found";
  }
  const ceiling = servingsCeiling(servings);
  if (input.servingsPlanned > ceiling) {
    return tooManyServings(ceiling);
  }
  if (await wouldExceedLimit(userId, "mealPlanEntries")) {
    return "limit-reached";
  }

  const now = new Date();
  const doc: MealPlanEntryDocument = {
    userId,
    recipeId,
    weekOf: new Date(input.weekOf),
    dayOfWeek: input.dayOfWeek,
    slot: input.slot,
    servingsPlanned: input.servingsPlanned,
    include: input.include ?? true,
    createdAt: now,
    updatedAt: now,
  };

  const result = await mealPlansCollection().insertOne(doc);
  if (await dropEntryIfRecipeGone(userId, result.insertedId, doc.recipeId)) {
    return "recipe-not-found";
  }
  return mapMealPlanEntry({ ...doc, _id: result.insertedId });
}

/**
 * Null when the entry does not exist or belongs to another user. Servings may
 * go up to servingsCeiling: what the entry already plans, or its recipe
 * makes, if either is more than the cap.
 */
export async function updateMealPlanEntry(
  userId: ObjectId,
  id: ObjectId,
  input: UpdateMealPlanEntryRequest,
): Promise<MealPlanEntry | "recipe-not-found" | FieldRefusal | null> {
  const existing = await mealPlansCollection().findOne({ _id: id, userId });
  if (!existing) {
    return null;
  }

  if (input.recipeId && !(await userOwns(recipesCollection(), userId, input.recipeId))) {
    return "recipe-not-found";
  }
  // The recipe is read only for a count past the cap and the entry's own.
  if (input.servingsPlanned !== undefined && input.servingsPlanned > servingsCeiling(existing.servingsPlanned)) {
    const recipeId = input.recipeId ? new ObjectId(input.recipeId) : existing.recipeId;
    const ceiling = servingsCeiling(existing.servingsPlanned, await recipeServings(userId, recipeId));
    if (input.servingsPlanned > ceiling) {
      return tooManyServings(ceiling);
    }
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

  const result = await mealPlansCollection().updateOne({ _id: existing._id, userId }, { $set: next });
  if (result.matchedCount === 0) {
    return null; // Deleted since the lookup (e.g. with its recipe).
  }
  // Moved to a recipe that was deleted meanwhile: the update is taken back,
  // so the 404 means nothing changed. Back on its old recipe, the entry
  // checks that one too, which may have been deleted while it was away.
  if (
    input.recipeId &&
    (await undoIfParentGone(recipesCollection(), userId, next.recipeId, () =>
      mealPlansCollection().updateOne(
        { _id: existing._id, userId, recipeId: next.recipeId },
        { $set: previousValues(existing, next) },
      ),
    ))
  ) {
    await dropEntryIfRecipeGone(userId, existing._id, existing.recipeId);
    return "recipe-not-found";
  }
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
/** The Groceries bucket as findGroceriesBucket left it: maybe archived. */
type FoundGroceriesBucket = GroceriesBucket & { archived: boolean };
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
 *
 * `found` is findGroceriesBucket's answer, read before generation decides
 * whether the list may be written; this writes only once it may.
 */
async function ensureGroceriesBucket(userId: ObjectId, found: FoundGroceriesBucket | null): Promise<GroceriesBucket> {
  if (found) {
    return unarchive(userId, found);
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
        sortOrder: await nextPosition(bucketsCollection(), { userId }, "sortOrder"),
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
      if (winner) return unarchive(userId, winner);
    }
  }
  throw new Error("Could not find a free name for the Groceries bucket");
}

/** The user's Groceries bucket as it is, or null if they have none. Writes nothing. */
async function findGroceriesBucket(userId: ObjectId): Promise<FoundGroceriesBucket | null> {
  const bucket = await bucketsCollection().findOne(
    { userId, system: GROCERIES_BUCKET.system },
    { projection: { _id: 1, name: 1, archivedAt: 1 } },
  );
  return bucket && { _id: bucket._id, name: bucket.name, archived: Boolean(bucket.archivedAt) };
}

async function unarchive(userId: ObjectId, bucket: FoundGroceriesBucket): Promise<GroceriesBucket> {
  if (bucket.archived) {
    await bucketsCollection().updateOne(
      { _id: bucket._id, userId },
      { $set: { archivedAt: null, updatedAt: new Date() } },
    );
  }
  return { _id: bucket._id, name: bucket.name };
}

/**
 * A merged quantity as `shopping` stores it: the amount the note shows, or
 * null for a mixed-unit line (or a store quantity with no usable number).
 */
function storedQuantity(quantity: ScaledQuantity): TodoShopping["quantity"] {
  if (quantity.displayOverride) {
    return null;
  }
  const numeric = renderedAmount(quantity);
  return Number.isFinite(numeric) ? { numeric, unit: quantity.unit, packaged: quantity.packaged } : null;
}

/**
 * The item a generated task is for: its `shopping.itemKey`, or, for a task
 * generated before Phase 4 T3 (no `shopping` field), its title's key. A task
 * whose title the user edited (`shopping: null`) is no longer a generated
 * line: null, so a regenerate neither updates nor deletes it.
 */
function storedItemKey(todo: TodoDocument): string | null {
  if (todo.shopping === undefined) {
    return groceryItemKey(todo.title);
  }
  const itemKey = todo.shopping?.itemKey;
  return typeof itemKey === "string" ? itemKey : null;
}

/**
 * Generation is a deliberate action (PRD §5): only entries with `include`
 * still true at the moment Generate is pressed feed the aggregation, and
 * nothing is written to the Groceries bucket until this runs. Entries,
 * recipes and todos are read through their mappers, so a stored document the
 * lists leave out (see lib/stored-documents) is left out here too.
 */
export async function generateShoppingListForWeek(
  userId: ObjectId,
  onSkipped: OnSkipped,
  weekOfIso: string,
  excludedIngredientNames: string[] = [],
  ingredientQuantityOverrides: IngredientQuantityOverride[] = [],
): Promise<GenerateShoppingListResponse | "limit-reached"> {
  const weekOf = new Date(weekOfIso);
  // In the preview's order (see compareMealPlanEntries).
  const entries = mapStored(
    "meal-plan entry",
    await mealPlansCollection().find({ userId, weekOf, include: true }).toArray(),
    mapMealPlanEntry,
    onSkipped,
  ).sort(compareMealPlanEntries);
  if (!entries.length) {
    const groceriesBucket = await ensureGroceriesBucket(userId, await findGroceriesBucket(userId));
    return {
      bucketId: groceriesBucket._id.toHexString(),
      bucketName: groceriesBucket.name,
      todos: [],
    };
  }

  const recipeIds = Array.from(new Set(entries.map((entry) => entry.recipeId))).map((id) => new ObjectId(id));
  const recipes = mapStored(
    "recipe",
    await recipesCollection()
      .find({ _id: { $in: recipeIds }, userId })
      .toArray(),
    mapRecipe,
    onSkipped,
  );
  const recipeMap = new Map(recipes.map((recipe) => [recipe.id, recipe]));

  const sources: ShoppingSource[] = [];
  for (const entry of entries) {
    const recipe = recipeMap.get(entry.recipeId);
    if (!recipe) {
      continue;
    }

    sources.push({
      recipeId: recipe.id,
      factor: entry.servingsPlanned / recipe.servings,
      ingredients: recipe.ingredients.map((ingredient) => ({
        name: ingredient.name,
        storeQuantity: ingredient.storeQuantity,
        bulk: ingredient.bulk,
      })),
    });
  }

  // The preview sends both by item key, as it keys its lines. They are keyed
  // again here (groceryItemKey is idempotent), so a page whose code is older
  // or newer than the server's, or one that still sends lowercased names,
  // still matches the server's lines.
  const excludedSet = new Set(excludedIngredientNames.map(groceryItemKey));
  // A Map, not a plain object: an ingredient named "constructor" must not
  // find Object.prototype's member as its override.
  const overrideByKey = new Map(
    ingredientQuantityOverrides.map(({ name, quantity }) => [groceryItemKey(name), quantity.trim()]),
  );
  // The plan's Monday, from the date the entries are stored under.
  const weekIso = mondayOf(dueDay(weekOf.toISOString()));
  const lines = aggregateShoppingList(sources)
    .filter((line) => !excludedSet.has(line.itemKey))
    .map((line) => {
      const override = overrideByKey.get(line.itemKey);
      const shopping: TodoShopping = {
        itemKey: line.itemKey,
        weekIso,
        occurrenceKey: groceryOccurrenceKey(weekIso, line.itemKey),
        // A typed amount is stored only when it is one amount, exactly as typed.
        quantity: override ? parseTypedQuantity(override) : storedQuantity(line.quantity),
        quantityText: override || line.display,
        fromRecipeIds: line.recipeIds.map((id) => new ObjectId(id)),
      };
      return {
        name: line.name,
        notes: override || line.display,
        shopping,
      };
    });

  // Only read until the limit check below passes, so a refused list writes
  // nothing, not even the bucket. With no Groceries bucket yet, no task is
  // in it.
  const found = await findGroceriesBucket(userId);
  const existingMealTasks = found
    ? await todosCollection()
        .find({ userId, bucketId: found._id, source: "mealPlan", status: "active" })
        .sort({ createdAt: 1, _id: 1 })
        .toArray()
    : [];
  const lineKeys = new Set(lines.map((line) => line.shopping.itemKey));
  // Each line's task: the oldest active generated task for its item.
  const existingByKey = new Map<string, WithId<TodoDocument>>();
  // Tasks this run removes:
  // - An ignored item's task, so a task generated before it was ignored
  //   doesn't linger.
  // - A second task for a line's item (two spellings an older list kept
  //   apart, "Chicken thighs" and "chicken thigh"). Left alone it would keep
  //   its old amount beside the updated one, and the item would be bought twice.
  const removedIds: ObjectId[] = [];
  for (const todo of existingMealTasks) {
    const key = storedItemKey(todo);
    if (key === null) {
      continue;
    }
    if (excludedSet.has(key) || (lineKeys.has(key) && existingByKey.has(key))) {
      removedIds.push(todo._id);
    } else if (lineKeys.has(key)) {
      existingByKey.set(key, todo);
    }
  }
  // Checked before anything is written: the tasks this run adds, less the ones it removes.
  const added = lines.filter((line) => !existingByKey.has(line.shopping.itemKey)).length;
  if (await wouldExceedLimit(userId, "todos", added - removedIds.length)) {
    return "limit-reached";
  }
  const groceriesBucket = await ensureGroceriesBucket(userId, found);
  const bucketId = groceriesBucket._id;
  if (removedIds.length) {
    await todosCollection().deleteMany({ _id: { $in: removedIds }, userId });
  }
  // This run's list: the tasks it updated or created, one per line.
  const listIds: ObjectId[] = [];

  let nextPriority = await nextPosition(todosCollection(), { userId }, "priorityOrder");
  const now = new Date();
  // One round trip for the whole list: update each line's existing task in
  // place, insert the rest with ids chosen here so listIds is known up front.
  //
  // A reused task now stands for this week's purchase, so an occurrence key a
  // cart send recorded on it for another week goes (Phase 7 T5): left in
  // place, the next cart build would warn "sent before", and the week's
  // purchase would land on the old week's event. This week's key stays (the
  // list made again after a send): the task still stands for the purchase
  // sent, and dropping the key would split it in two once the task is renamed
  // and completed. The unset is its own write, filtered on the key, after the
  // new `shopping` (the bulk write is ordered): a send writing this week's key
  // meanwhile keeps it, and once `shopping` is this week's a late write of the
  // old week's key matches nothing (the cart's `keyOwnerFilter`).
  const writes: AnyBulkWriteOperation<TodoDocument>[] = lines.flatMap((line): AnyBulkWriteOperation<TodoDocument>[] => {
    const existing = existingByKey.get(line.shopping.itemKey);
    if (existing) {
      listIds.push(existing._id);
      return [
        {
          updateOne: {
            filter: { _id: existing._id, userId },
            update: { $set: { notes: line.notes, shopping: line.shopping, updatedAt: now, source: "mealPlan" } },
          },
        },
        {
          updateOne: {
            filter: {
              _id: existing._id,
              userId,
              cartOccurrenceKey: { $exists: true, $ne: line.shopping.occurrenceKey },
            },
            update: { $unset: { cartOccurrenceKey: "" } },
          },
        },
      ];
    }
    const _id = new ObjectId();
    listIds.push(_id);
    return [
      {
        insertOne: {
          document: {
            _id,
            userId,
            title: line.name,
            notes: line.notes,
            bucketId,
            status: "active",
            isFlagged: false,
            source: "mealPlan",
            dueDate: null,
            priorityOrder: nextPriority++,
            completedAt: null,
            shopping: line.shopping,
            createdAt: now,
            updatedAt: now,
          },
        },
      },
    ];
  });
  if (writes.length) {
    await todosCollection().bulkWrite(writes);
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
    todos: mapStored("todo", listTodos, mapTodo, onSkipped),
  };
}
