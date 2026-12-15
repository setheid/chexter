/**
 * What each recipe shows from a `GET /api/recipe-deals` answer (Phase 5 T7).
 * Pure: the answer names ingredients by id, so nothing here matches names.
 */
import type { Recipe } from "@todo-app/shared";
import type { MealIdeaBatch } from "@todo-app/shared/meal-ideas";
import type { RecipeDealsResponse } from "@todo-app/shared/recipe-deals";

import type { RecipeDealsState } from "../hooks/useRecipeDeals";

export type RecipeMarks = {
  /**
   * The chip's number: the items on sale, each once. Counted from what's kept
   * here rather than taken from `onSaleCount`, so it matches the names and
   * the details' tags when an item is skipped.
   */
  count: number;
  /** Ingredient id → the item whose deals mark it. */
  itemByIngredient: ReadonlyMap<string, string>;
  /** The items on sale by the recipe's own ingredient names, each item once, in the answer's order. */
  names: string[];
};

/**
 * Marks by recipe id, in the answer's ranking (a Map keeps insertion order).
 * A recipe whose `updatedAt` differs from the answer's gets none: it was
 * saved since, and saving gives its ingredients new ids, so the old marks
 * can't be trusted until the next answer. Nor does a recipe the user no
 * longer has, or an ingredient the answer has no deals for.
 */
export function marksByRecipe(recipes: readonly Recipe[], response: RecipeDealsResponse): Map<string, RecipeMarks> {
  const byId = new Map(recipes.map((recipe) => [recipe.id, recipe]));
  const marks = new Map<string, RecipeMarks>();
  for (const entry of response.recipes) {
    const recipe = byId.get(entry.recipeId);
    if (!recipe || recipe.updatedAt !== entry.updatedAt) {
      continue;
    }
    const nameById = new Map(recipe.ingredients.map((ingredient) => [ingredient.id, ingredient.name]));
    const itemByIngredient = new Map<string, string>();
    const nameByItem = new Map<string, string>();
    for (const { ingredientId, itemKey } of entry.onSale) {
      const name = nameById.get(ingredientId);
      if (name === undefined || !response.deals[itemKey]) {
        continue;
      }
      itemByIngredient.set(ingredientId, itemKey);
      if (!nameByItem.has(itemKey)) {
        nameByItem.set(itemKey, name);
      }
    }
    if (itemByIngredient.size > 0) {
      marks.set(recipe.id, { count: nameByItem.size, itemByIngredient, names: [...nameByItem.values()] });
    }
  }
  return marks;
}

/** "Chicken thighs, onion": the first name as the recipe writes it, the rest lowercased. */
export function joinIngredientNames(names: readonly string[]): string {
  return names.map((name, index) => (index === 0 ? name : name.toLowerCase())).join(", ");
}

/**
 * What a sale check's answer announces: how many recipes have something on
 * sale, or why there are no marks. Null for none on sale (the owner's call:
 * nothing is announced for none) and while there is no answer.
 */
export function dealsAnnouncement(status: RecipeDealsState["status"], recipesOnSale: number): string | null {
  switch (status) {
    case "ready":
      if (recipesOnSale === 0) {
        return null;
      }
      return `${recipesOnSale} ${recipesOnSale === 1 ? "recipe has" : "recipes have"} ingredients on sale this week.`;
    case "no-store":
      return "Choose your Kroger store in Preferences to see which ingredients are on sale.";
    case "error":
      return "Sales couldn't be checked right now.";
    default:
      return null;
  }
}

/**
 * What each meal idea shows from recipe-deals' `ideas` (Phase 6 T8): matched
 * by idea id, and to the batch shown by `updatedAt` (its `createdAt`), so a
 * newer batch's ideas never take an older answer's marks. Each line is named
 * by its place in the idea ("0").
 */
export type IdeaMarks = {
  /** The chip"s number: items on sale, each once. */
  count: number;
  /** Line place → the item whose deals mark it. */
  itemByLine: ReadonlyMap<number, string>;
};

export function marksByIdea(batch: MealIdeaBatch | null, response: RecipeDealsResponse | null): Map<string, IdeaMarks> {
  const marks = new Map<string, IdeaMarks>();
  if (!batch || batch.status !== "ready" || !response) return marks;
  const byId = new Map(batch.ideas.map((idea) => [idea.id, idea]));
  for (const entry of response.ideas) {
    const idea = byId.get(entry.recipeId);
    if (!idea || entry.updatedAt !== batch.createdAt) continue;
    const itemByLine = new Map<number, string>();
    for (const { ingredientId, itemKey } of entry.onSale) {
      const place = Number(ingredientId);
      if (!Number.isInteger(place) || !idea.ingredients[place] || !response.deals[itemKey]) continue;
      itemByLine.set(place, itemKey);
    }
    if (itemByLine.size > 0) marks.set(idea.id, { count: new Set(itemByLine.values()).size, itemByLine });
  }
  return marks;
}
