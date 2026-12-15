import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";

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
import { dayLabel, slotLabel } from "../lib/mealPlanLabels";
import { useAnnouncer } from "./useAnnouncer";

type ErrorReporter = (message: string | null) => void;

/** "Monday Dinner", as the Weekly Plan names a slot. */
function slotName(entry: Pick<MealPlanEntry, "dayOfWeek" | "slot">): string {
  return `${dayLabel(entry.dayOfWeek)} ${slotLabel(entry.slot)}`;
}

/**
 * Owns recipes, the weekly plan, and the selected week. Generating a shopping
 * list writes into the Groceries bucket, so the caller supplies
 * `onGroceriesChanged` (typically the todos refresh) to sync that state. Each
 * success is announced through `useAnnouncer` and clears `onError`, the app's
 * alert banner; a failure goes to the banner. A response that lands after
 * sign-out is dropped, so it can't bring back, announce or report anything of
 * the previous user's.
 */
export function useMealPlanning(enabled: boolean, onError: ErrorReporter, onGroceriesChanged: () => Promise<void>) {
  const [recipes, setRecipes] = useState<Recipe[]>([]);
  const [entries, setEntries] = useState<MealPlanEntry[]>([]);
  const [weekOf, setWeekOf] = useState(startOfWeekIso);
  const { announce, clear: clearAnnouncement } = useAnnouncer();
  // A fresh token per signed-in session, null while signed out. Each request
  // notes the one it started under and applies its result only if that
  // session is still current.
  const sessionToken = useRef<object | null>(null);
  // Loads started so far; see `load`.
  const loadCount = useRef(0);
  // The latest recipes and entries, for naming a meal in an announcement made
  // after a request returns: the render that sent it may be out of date.
  const latest = useRef({ recipes, entries });
  useEffect(() => {
    latest.current = { recipes, entries };
  }, [recipes, entries]);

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

  // Recipes and every planned meal (the plan isn't fetched week by week).
  // State is set only in the promise callbacks, never synchronously, so the
  // sign-in effect below can call this.
  // Only the latest load applies, as in useTodos: an older one landing last
  // can't put an older plan back.
  const load = useCallback(
    (token: object): Promise<void> => {
      const thisLoad = ++loadCount.current;
      const isLatest = () => sessionToken.current === token && loadCount.current === thisLoad;
      return Promise.all([api.listRecipes(), api.listMealPlanEntries()]).then(
        ([recipeResponse, entriesResponse]) => {
          if (isLatest()) {
            setRecipes(recipeResponse.recipes);
            setEntries(entriesResponse.entries);
          }
        },
        (error: unknown) => {
          if (isLatest()) {
            onError(toErrorMessage(error, "Unable to load meal planning data"));
          }
        },
      );
    },
    [onError],
  );

  // An Effect Event, so the load runs once per sign-in whatever `onError`'s identity.
  const loadForNewSession = useEffectEvent((token: object) => {
    void load(token);
  });

  // The first load after sign-in.
  useEffect(() => {
    if (!enabled) {
      return;
    }
    const token = {};
    sessionToken.current = token;
    loadForNewSession(token);
    return () => {
      sessionToken.current = null;
      // The last announcement may name one of this user's recipes. This
      // clears only what this hook announced.
      clearAnnouncement();
    };
  }, [enabled, clearAnnouncement]);

  /**
   * Reloads recipes and the plan for the current session, e.g. back online
   * after showing cached data; a no-op while signed out.
   */
  const refresh = useCallback(async (): Promise<void> => {
    const token = sessionToken.current;
    if (token) {
      await load(token);
    }
  }, [load]);

  /** The recipe's name as it is now, not as it was when a request was sent. */
  function recipeName(recipeId: string): string | undefined {
    return latest.current.recipes.find((recipe) => recipe.id === recipeId)?.name;
  }

  /** After a success: clears any earlier failure from the banner and announces `message`. */
  function succeeded(message: string): void {
    onError(null);
    announce(message);
  }

  /** Reports a failure, unless the session the request was made in has ended. */
  function reportFor(token: object | null, message: string): void {
    if (sessionToken.current === token) {
      onError(message);
    }
  }

  async function createRecipe(input: CreateRecipeRequest): Promise<Recipe | null> {
    const token = sessionToken.current;
    try {
      const recipe = await api.createRecipe(input);
      if (sessionToken.current !== token) {
        return null;
      }
      setRecipes((current) => [recipe, ...current]);
      succeeded(`Recipe ${recipe.name} saved`);
      return recipe;
    } catch (error) {
      reportFor(token, toErrorMessage(error, "Unable to create recipe"));
      return null;
    }
  }

  async function updateRecipe(recipeId: string, input: UpdateRecipeRequest): Promise<Recipe | null> {
    const token = sessionToken.current;
    try {
      const updated = await api.updateRecipe(recipeId, input);
      if (sessionToken.current !== token) {
        return null;
      }
      setRecipes((current) => current.map((recipe) => (recipe.id === recipeId ? updated : recipe)));
      succeeded(`Recipe ${updated.name} saved`);
      return updated;
    } catch (error) {
      reportFor(token, toErrorMessage(error, "Unable to update recipe"));
      return null;
    }
  }

  async function deleteRecipe(recipeId: string): Promise<void> {
    const token = sessionToken.current;
    try {
      await api.deleteRecipe(recipeId);
      if (sessionToken.current !== token) {
        return;
      }
      const name = recipeName(recipeId);
      setRecipes((current) => current.filter((recipe) => recipe.id !== recipeId));
      setEntries((current) => current.filter((entry) => entry.recipeId !== recipeId));
      succeeded(name ? `Recipe ${name} deleted` : "Recipe deleted");
    } catch (error) {
      reportFor(token, toErrorMessage(error, "Unable to delete recipe"));
    }
  }

  async function addEntry(input: {
    recipeId: string;
    dayOfWeek: MealPlanDay;
    slot: MealSlot;
    servingsPlanned: number;
  }): Promise<boolean> {
    const token = sessionToken.current;
    try {
      const entry = await api.createMealPlanEntry({
        recipeId: input.recipeId,
        weekOf: new Date(weekOf).toISOString(),
        dayOfWeek: input.dayOfWeek,
        slot: input.slot,
        servingsPlanned: input.servingsPlanned,
      });
      if (sessionToken.current !== token) {
        return false;
      }
      setEntries((current) => [...current, entry]);
      succeeded(`Added ${recipeName(entry.recipeId) ?? "the meal"} to ${slotName(entry)}`);
      return true;
    } catch (error) {
      reportFor(token, toErrorMessage(error, "Unable to add the meal"));
      return false;
    }
  }

  async function updateEntry(entryId: string, input: UpdateMealPlanEntryRequest): Promise<void> {
    const token = sessionToken.current;
    try {
      const updated = await api.updateMealPlanEntry(entryId, input);
      if (sessionToken.current !== token) {
        return;
      }
      setEntries((current) => current.map((entry) => (entry.id === entryId ? updated : entry)));
      onError(null);
    } catch (error) {
      reportFor(token, toErrorMessage(error, "Unable to update the meal"));
    }
  }

  // Servings changes aren't announced: each stepper's value is an <output>,
  // which reads the new count itself.
  async function deleteEntry(entryId: string): Promise<void> {
    const token = sessionToken.current;
    try {
      await api.deleteMealPlanEntry(entryId);
      if (sessionToken.current !== token) {
        return;
      }
      const entry = latest.current.entries.find((item) => item.id === entryId);
      setEntries((current) => current.filter((item) => item.id !== entryId));
      succeeded(entry ? `Removed ${recipeName(entry.recipeId) ?? "the meal"} from ${slotName(entry)}` : "Meal removed");
    } catch (error) {
      reportFor(token, toErrorMessage(error, "Unable to remove the meal"));
    }
  }

  /**
   * Generates the week's list into the Groceries bucket and, once the bucket
   * is reloaded, announces how many items the list has ("Shopping list
   * generated: 12 items in Groceries"). The server sends the bucket's current
   * name, since the user may have renamed it, and only this list's tasks, not
   * earlier weeks' still in the bucket.
   */
  async function generateShoppingList(overrides: Omit<GenerateShoppingListRequest, "weekOf"> = {}): Promise<void> {
    const token = sessionToken.current;
    try {
      const { bucketName, todos } = await api.generateShoppingList({
        weekOf: new Date(weekOf).toISOString(),
        ...overrides,
      });
      if (sessionToken.current !== token) {
        return;
      }
      onError(null);
      await onGroceriesChanged();
      if (sessionToken.current !== token) {
        return;
      }
      announce(`Shopping list generated: ${todos.length} ${todos.length === 1 ? "item" : "items"} in ${bucketName}`);
    } catch (error) {
      reportFor(token, toErrorMessage(error, "Unable to generate the shopping list"));
    }
  }

  return {
    recipes,
    entries,
    weekOf,
    setWeekOf,
    refresh,
    createRecipe,
    updateRecipe,
    deleteRecipe,
    addEntry,
    updateEntry,
    deleteEntry,
    generateShoppingList,
  };
}
