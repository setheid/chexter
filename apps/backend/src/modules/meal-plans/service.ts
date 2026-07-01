import { ObjectId } from "mongodb";

import { todoSchema, type GenerateShoppingListResponse } from "@todo-app/shared";

import { bucketsCollection, mealPlansCollection, recipesCollection, todosCollection, type RecipeDocument } from "../../db/collections";

const DEFAULT_GROCERIES_BUCKET_NAME = "Groceries";
const DEFAULT_GROCERIES_BUCKET_COLOR = "#22C55E";

/**
 * A scaled store quantity carried through aggregation. Rounding for packaged
 * units is intentionally deferred until {@link renderQuantity} so that multiple
 * recipe contributions are summed *before* rounding up to whole packages. This
 * avoids over-counting (e.g. two recipes each needing half a bag should yield
 * one bag, not two).
 */
export type ScaledQuantity = {
  /** Raw, un-rounded scaled amount. Null only for the empty/identity value. */
  numeric: number | null;
  /** Unit token preserved for display, e.g. "lbs", "bag". Null when unitless. */
  unit: string | null;
  /** Whether the unit is sold in whole packages and must round up at render. */
  packaged: boolean;
  /** Base text for non-parseable quantities (e.g. "a pinch"); null otherwise. */
  text: string | null;
  /** Terminal rendered string for unmergeable mixed-unit combinations. */
  displayOverride: string | null;
};

export type ShoppingSourceIngredient = {
  name: string;
  bestStore: string | null;
  storeQuantity: string;
};

export type ShoppingSource = {
  ingredients: ShoppingSourceIngredient[];
  factor: number;
};

export type ShoppingLine = {
  name: string;
  normalizedName: string;
  /** Rendered, fully-merged quantity (packaging rounding applied). */
  display: string;
  bestStore: string | null;
  /** The task note text: quantity plus best store when present. */
  detail: string;
};

export function normalizeIngredientName(name: string) {
  return name.trim().toLowerCase();
}

export function formatNumber(value: number) {
  if (Number.isInteger(value)) {
    return String(value);
  }

  return value.toFixed(2).replace(/\.00$/, "").replace(/(\.\d*[1-9])0+$/, "$1");
}

export function isPackagedUnit(unit: string) {
  return /bag|box|pack|package|pkg|bottle|jar|can|bunch|head|each|clove|loaf|stick/i.test(unit);
}

/**
 * Scale a raw `storeQuantity` string by `factor` without rounding. Packaging
 * round-up is recorded via the `packaged` flag and applied later at render time.
 */
export function scaleStoreQuantity(storeQuantity: string, factor: number): ScaledQuantity {
  const trimmed = storeQuantity.trim();
  const numericMatch = trimmed.match(/^(\d+(?:\.\d+)?)\s*(.*)$/);

  if (!numericMatch) {
    // Non-parseable amount (e.g. "a pinch"). Treat the whole string as a unit of
    // its own and scale the count, rounding up to whole units at render time.
    return {
      numeric: factor,
      unit: null,
      packaged: true,
      text: trimmed,
      displayOverride: null,
    };
  }

  const [, rawNumber, rawUnit] = numericMatch;
  const unit = rawUnit.trim();
  const parsed = Number.parseFloat(rawNumber);

  return {
    numeric: parsed * factor,
    unit: unit || null,
    packaged: unit ? isPackagedUnit(unit) : false,
    text: null,
    displayOverride: null,
  };
}

function unitKey(quantity: ScaledQuantity) {
  return (quantity.unit ?? "").toLowerCase();
}

function canMerge(left: ScaledQuantity, right: ScaledQuantity) {
  if (left.displayOverride || right.displayOverride) {
    return false;
  }

  if (left.text !== null || right.text !== null) {
    // Non-parseable amounts merge only when their base text matches.
    return left.text !== null && right.text !== null && left.text.toLowerCase() === right.text.toLowerCase();
  }

  // Parseable amounts merge only when their units match (case-insensitive).
  return unitKey(left) === unitKey(right);
}

/**
 * Combine two scaled quantities. Same-unit (or same-text) amounts are summed and
 * kept fractional; mismatched units fall back to a concatenated display string
 * (unit-aware reconciliation such as oz↔lbs is a v2 concern per the PRD).
 */
export function mergeScaledQuantities(left: ScaledQuantity, right: ScaledQuantity): ScaledQuantity {
  if (canMerge(left, right)) {
    return {
      numeric: (left.numeric ?? 0) + (right.numeric ?? 0),
      unit: left.unit ?? right.unit,
      packaged: left.packaged || right.packaged,
      text: left.text ?? right.text,
      displayOverride: null,
    };
  }

  return {
    numeric: null,
    unit: null,
    packaged: false,
    text: null,
    displayOverride: `${renderQuantity(left)} + ${renderQuantity(right)}`,
  };
}

/** Render a fully-merged quantity, applying whole-package round-up last. */
export function renderQuantity(quantity: ScaledQuantity): string {
  if (quantity.displayOverride) {
    return quantity.displayOverride;
  }

  if (quantity.text !== null) {
    const multiplier = Math.max(1, Math.ceil(quantity.numeric ?? 1));
    return multiplier <= 1 ? quantity.text : `${multiplier} x ${quantity.text}`;
  }

  if (quantity.numeric === null) {
    return "";
  }

  const value = quantity.packaged ? Math.ceil(quantity.numeric) : quantity.numeric;
  return quantity.unit ? `${formatNumber(value)} ${quantity.unit}` : formatNumber(value);
}

function ingredientLine(display: string, bestStore: string | null) {
  return bestStore ? `${display} · ${bestStore}` : display;
}

type AggregatedIngredient = {
  name: string;
  normalizedName: string;
  quantity: ScaledQuantity;
  bestStore: string | null;
};

/**
 * Pure aggregation: scale, merge by ingredient name (case-insensitive), and
 * render every line. Contains all of the generation correctness logic and is
 * fully testable without a database.
 */
export function aggregateShoppingList(sources: ShoppingSource[]): ShoppingLine[] {
  const aggregated = new Map<string, AggregatedIngredient>();

  for (const source of sources) {
    for (const ingredient of source.ingredients) {
      const normalizedName = normalizeIngredientName(ingredient.name);
      const scaledQuantity = scaleStoreQuantity(ingredient.storeQuantity, source.factor);
      const existing = aggregated.get(normalizedName);

      if (!existing) {
        aggregated.set(normalizedName, {
          name: ingredient.name.trim(),
          normalizedName,
          quantity: scaledQuantity,
          bestStore: ingredient.bestStore,
        });
        continue;
      }

      existing.quantity = mergeScaledQuantities(existing.quantity, scaledQuantity);
      if (!existing.bestStore && ingredient.bestStore) {
        existing.bestStore = ingredient.bestStore;
      }
    }
  }

  return Array.from(aggregated.values()).map((ingredient) => {
    const display = renderQuantity(ingredient.quantity);
    return {
      name: ingredient.name,
      normalizedName: ingredient.normalizedName,
      display,
      bestStore: ingredient.bestStore,
      detail: ingredientLine(display, ingredient.bestStore),
    };
  });
}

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

export async function generateShoppingListForWeek(weekOfIso: string): Promise<GenerateShoppingListResponse> {
  const weekOf = new Date(weekOfIso);
  const entries = await mealPlansCollection().find({ weekOf }).toArray();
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
