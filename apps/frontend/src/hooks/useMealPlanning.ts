import { useEffect, useEffectEvent, useState } from "react";

import type {
  CreateRecipeRequest,
  GenerateShoppingListRequest,
  MealPlanDay,
  MealPlanEntry,
  MealSlot,
  Recipe,
  UpdateMealPlanEntryRequest,
  UpdateRecipeRequest,
} from "@todo-app/shared";

import * as api from "../lib/api";
import { startOfWeekIso } from "../lib/date";
import { toErrorMessage } from "../lib/errors";

type ErrorReporter = (message: string | null) => void;

/**
 * Owns recipes, the weekly plan, and the selected week. Generating a shopping
 * list writes into the Groceries bucket, so the caller supplies
 * `onGroceriesChanged` (typically the todos refresh) to sync that state.
 */
export function useMealPlanning(enabled: boolean, onError: ErrorReporter, onGroceriesChanged: () => Promise<void>) {
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [entries, setEntries] = useState<MealPlanEntry[]>([]);
  const [weekOf, setWeekOf] = useState(startOfWeekIso);

  // Signing out drops the previous user's data. Reset while rendering, not in
  // an effect, so it never paints after the switch.
  const [wasEnabled, setWasEnabled] = useState(enabled);
  if (enabled !== wasEnabled) {
    setWasEnabled(enabled);
    if (!enabled) {
      setRecipes([]);
      setEntries([]);
    }
  }

  // An Effect Event, so the load below runs once per sign-in whatever `onError`'s identity.
  const reportLoadError = useEffectEvent((error: unknown) => {
    onError(toErrorMessage(error, "Unable to load meal planning data"));
  });

  // The first load after sign-in. A response that lands after sign-out is
  // dropped, so it can't bring the previous user's data back.
  useEffect(() => {
    if (!enabled) {
      return;
    }
    let isCurrent = true;
    Promise.all([api.listRecipes(), api.listMealPlanEntries()]).then(
      ([recipeResponse, entriesResponse]) => {
        if (isCurrent) {
          setRecipes(recipeResponse.recipes);
          setEntries(entriesResponse.entries);
        }
      },
      (error: unknown) => {
        if (isCurrent) {
          reportLoadError(error);
        }
      },
    );
    return () => {
      isCurrent = false;
    };
  }, [enabled]);

  async function createRecipe(input: CreateRecipeRequest): Promise<Recipe | null> {
    try {
      const recipe = await api.createRecipe(input);
      setRecipes((current) => [recipe, ...current]);
      return recipe;
    } catch (error) {
      onError(toErrorMessage(error, "Unable to create recipe"));
      return null;
    }
  }

  async function updateRecipe(recipeId: string, input: UpdateRecipeRequest): Promise<Recipe | null> {
    try {
      const updated = await api.updateRecipe(recipeId, input);
      setRecipes((current) => current.map((recipe) => (recipe.id === recipeId ? updated : recipe)));
      return updated;
    } catch (error) {
      onError(toErrorMessage(error, "Unable to update recipe"));
      return null;
    }
  }

  async function deleteRecipe(recipeId: string): Promise<void> {
    try {
      await api.deleteRecipe(recipeId);
      setRecipes((current) => current.filter((recipe) => recipe.id !== recipeId));
      setEntries((current) => current.filter((entry) => entry.recipeId !== recipeId));
    } catch (error) {
      onError(toErrorMessage(error, "Unable to delete recipe"));
    }
  }

  async function addEntry(input: {
    recipeId: string;
    dayOfWeek: MealPlanDay;
    slot: MealSlot;
    servingsPlanned: number;
  }): Promise<void> {
    try {
      const entry = await api.createMealPlanEntry({
        recipeId: input.recipeId,
        weekOf: new Date(weekOf).toISOString(),
        dayOfWeek: input.dayOfWeek,
        slot: input.slot,
        servingsPlanned: input.servingsPlanned,
      });
      setEntries((current) => [...current, entry]);
    } catch (error) {
      onError(toErrorMessage(error, "Unable to add the meal"));
    }
  }

  async function updateEntry(entryId: string, input: UpdateMealPlanEntryRequest): Promise<void> {
    try {
      const updated = await api.updateMealPlanEntry(entryId, input);
      setEntries((current) => current.map((entry) => (entry.id === entryId ? updated : entry)));
    } catch (error) {
      onError(toErrorMessage(error, "Unable to update the meal"));
    }
  }

  async function deleteEntry(entryId: string): Promise<void> {
    try {
      await api.deleteMealPlanEntry(entryId);
      setEntries((current) => current.filter((entry) => entry.id !== entryId));
    } catch (error) {
      onError(toErrorMessage(error, "Unable to remove the meal"));
    }
  }

  async function generateShoppingList(overrides: Omit<GenerateShoppingListRequest, "weekOf"> = {}): Promise<void> {
    try {
      await api.generateShoppingList({ weekOf: new Date(weekOf).toISOString(), ...overrides });
      await onGroceriesChanged();
    } catch (error) {
      onError(toErrorMessage(error, "Unable to generate the shopping list"));
    }
  }

  return {
    recipes,
    entries,
    weekOf,
    setWeekOf,
    createRecipe,
    updateRecipe,
    deleteRecipe,
    addEntry,
    updateEntry,
    deleteEntry,
    generateShoppingList,
  };
}
