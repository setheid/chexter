import { ObjectId } from "mongodb";

import { aggregateShoppingList, todoSchema, type GenerateShoppingListResponse, type ShoppingSource } from "@todo-app/shared";

import { bucketsCollection, mealPlansCollection, recipesCollection, todosCollection, type RecipeDocument } from "../../db/collections";

const DEFAULT_GROCERIES_BUCKET_NAME = "Groceries";
// PRD §1: Groceries bucket color is teal.
const DEFAULT_GROCERIES_BUCKET_COLOR = "#00B8C4";

async function ensureGroceriesBucket() {
  const existing = await bucketsCollection().findOne({
    name: DEFAULT_GROCERIES_BUCKET_NAME,
    type: "shopping",
    archivedAt: null,
  });
  if (existing) {
    return existing;
  }

  const now = new Date();
  const sortOrder = await bucketsCollection().countDocuments();
  const result = await bucketsCollection().insertOne({
    name: DEFAULT_GROCERIES_BUCKET_NAME,
    type: "shopping",
    color: DEFAULT_GROCERIES_BUCKET_COLOR,
    sortOrder,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
  });

  return {
    _id: result.insertedId,
    name: DEFAULT_GROCERIES_BUCKET_NAME,
    type: "shopping" as const,
    color: DEFAULT_GROCERIES_BUCKET_COLOR,
    sortOrder,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Generation is a deliberate action (PRD §5): only entries with `include`
 * still true at the moment Generate is pressed feed the aggregation, and
 * nothing is written to the Groceries bucket until this runs.
 */
export async function generateShoppingListForWeek(weekOfIso: string): Promise<GenerateShoppingListResponse> {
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
      })),
    });
  }

  const lines = aggregateShoppingList(sources);

  const groceriesBucket = await ensureGroceriesBucket();
  const bucketId = groceriesBucket._id!;
  const existingMealTasks = await todosCollection().find({ bucketId, source: "mealPlan", status: "active" }).toArray();
  const existingByName = new Map(existingMealTasks.map((todo) => [todo.title.trim().toLowerCase(), todo]));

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
    todos: bucketTodos.map((todo) =>
      todoSchema.parse({
        id: todo._id!.toHexString(),
        title: todo.title,
        notes: todo.notes ?? null,
        bucketId: todo.bucketId ? todo.bucketId.toHexString() : null,
        status: todo.status,
        isFlagged: todo.isFlagged ?? false,
        source: todo.source ?? "manual",
        dueDate: todo.dueDate ? todo.dueDate.toISOString() : null,
        priorityOrder: todo.priorityOrder,
        completedAt: todo.completedAt ? todo.completedAt.toISOString() : null,
        createdAt: todo.createdAt.toISOString(),
        updatedAt: todo.updatedAt.toISOString(),
      }),
    ),
  };
}
