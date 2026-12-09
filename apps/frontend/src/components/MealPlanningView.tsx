import { useEffect, useMemo, useRef, useState } from "react";

import type {
  Bucket,
  CreateRecipeRequest,
  GenerateShoppingListRequest,
  MealPlanDay,
  MealPlanEntry,
  MealSlot,
  Recipe,
  UpdateRecipeRequest,
} from "@todo-app/shared";

import { useAnnouncer } from "../hooks/useAnnouncer";
import { useRecipeDeals } from "../hooks/useRecipeDeals";
import { dealsAnnouncement, marksByRecipe, type RecipeMarks } from "../lib/recipeMarks";
import { MealPlanBoard } from "./MealPlanBoard";
import { RecipeLibrary, type RecipeLibraryDeals } from "./RecipeLibrary";
import { ShoppingListPanel } from "./ShoppingListPanel";
import "./MealPlanning.css";

type MealPlanningViewProps = {
  weekOf: string;
  entries: MealPlanEntry[];
  recipes: Recipe[];
  buckets: Bucket[];
  onWeekOfChange: (value: string) => void;
  /** Resolves to null when the save fails (the error is already reported). */
  onCreateRecipe: (input: CreateRecipeRequest) => Promise<Recipe | null>;
  onUpdateRecipe: (recipeId: string, input: UpdateRecipeRequest) => Promise<Recipe | null>;
  onDeleteRecipe: (recipeId: string) => Promise<void>;
  onAddEntry: (input: {
    recipeId: string;
    dayOfWeek: MealPlanDay;
    slot: MealSlot;
    servingsPlanned: number;
  }) => Promise<void>;
  onUpdateEntry: (entryId: string, input: { servingsPlanned?: number; include?: boolean }) => Promise<void>;
  onDeleteEntry: (entryId: string) => Promise<void>;
  onGenerate: (overrides: Omit<GenerateShoppingListRequest, "weekOf">) => Promise<void>;
  onNavigateToGroceries: (bucket: Bucket) => void;
  /** Where a pending line's item (by its `itemKey`) is bought, or null for the usual store (Phase 4 T13). */
  storeOfKey?: (itemKey: string) => string | null;
  /**
   * The server's `features.kroger`, and the user hasn't turned Kroger off: on,
   * the screen marks recipes with ingredients on sale (Phase 5 T7).
   */
  krogerEnabled: boolean;
  /** Opens Preferences, where the Kroger store is chosen. */
  onOpenPreferences: () => void;
  /** Turns Kroger off for the user; resolves to whether it saved. Absent: not offered. */
  onTurnOffKroger?: () => Promise<boolean>;
  /** The server said the user had turned Kroger off: the app loads the choice again. */
  onKrogerTurnedOff?: () => void;
};

const NO_MARKS: ReadonlyMap<string, RecipeMarks> = new Map();

type Tab = "recipes" | "week" | "list";

/**
 * The Meal planning screen: recipes, the weekly plan and the shopping list.
 * A lazy chunk (Phase 5 T0), with its styles in MealPlanning.css. Its data
 * (useMealPlanning) stays in App and loads at sign-in; only the code waits.
 *
 * Sales (Phase 5 T7) are asked for each time the screen opens and after each
 * recipe save or deletion (useRecipeDeals), and shown as marks on the user's
 * recipes when the answer arrives.
 */
export default function MealPlanningView({
  weekOf,
  entries,
  recipes,
  buckets,
  onWeekOfChange,
  onCreateRecipe,
  onUpdateRecipe,
  onDeleteRecipe,
  onAddEntry,
  onUpdateEntry,
  onDeleteEntry,
  onGenerate,
  onNavigateToGroceries,
  storeOfKey,
  krogerEnabled,
  onOpenPreferences,
  onTurnOffKroger,
  onKrogerTurnedOff,
}: MealPlanningViewProps) {
  const [tab, setTab] = useState<Tab>("recipes");
  const { state: dealsState, refresh: refreshDeals } = useRecipeDeals(krogerEnabled, onKrogerTurnedOff);
  const response = dealsState.status === "ready" ? dealsState.response : null;
  const marks = useMemo(() => (response ? marksByRecipe(recipes, response) : NO_MARKS), [recipes, response]);
  // Turned off from the no-store line this visit: the line stays, saying how to turn it back on.
  const [turnedOff, setTurnedOff] = useState(false);
  const { announce } = useAnnouncer();

  async function turnOffKroger() {
    if (!onTurnOffKroger) return false;
    // Set first, so the line stays mounted when the save turns `krogerEnabled` off.
    setTurnedOff(true);
    if (!(await onTurnOffKroger())) {
      setTurnedOff(false);
      return false;
    }
    announce("Kroger is off. You can turn it back on in Preferences.");
    return true;
  }

  const deals: RecipeLibraryDeals | undefined =
    krogerEnabled || turnedOff
      ? {
          state: dealsState,
          marks,
          dealsByItem: response?.deals ?? {},
          onOpenPreferences,
          onTurnOff: onTurnOffKroger ? turnOffKroger : undefined,
          turnedOff: turnedOff && !krogerEnabled,
        }
      : undefined;

  // Announced once a visit each: that sales are being checked, then what the
  // visit's first answer found. A later answer (after a save or a reconnect)
  // isn't announced: it would talk over "Recipe … saved". The refs keep
  // StrictMode's second effect run from repeating them.
  const announcedChecking = useRef(false);
  const announcedAnswer = useRef(false);
  const checking = dealsState.status === "loading";
  useEffect(() => {
    if (checking && !announcedChecking.current) {
      announcedChecking.current = true;
      announce("Checking sales at your store…");
    }
  }, [checking, announce]);
  const answered = dealsState.status === "ready" || dealsState.status === "no-store" || dealsState.status === "error";
  const answerMessage = dealsAnnouncement(dealsState.status, marks.size);
  useEffect(() => {
    if (answered && !announcedAnswer.current) {
      announcedAnswer.current = true;
      if (answerMessage) {
        announce(answerMessage);
      }
    }
  }, [answered, answerMessage, announce]);

  // Saving a recipe gives its ingredients new ids, so its marks go until the
  // next answer: ask again after each change.
  async function createRecipe(input: CreateRecipeRequest) {
    const saved = await onCreateRecipe(input);
    if (saved) {
      refreshDeals();
    }
    return saved;
  }

  async function updateRecipe(recipeId: string, input: UpdateRecipeRequest) {
    const saved = await onUpdateRecipe(recipeId, input);
    if (saved) {
      refreshDeals();
    }
    return saved;
  }

  async function deleteRecipe(recipeId: string) {
    await onDeleteRecipe(recipeId);
    refreshDeals();
  }

  return (
    <section className="board single-column meal-layout">
      <section className="card meal-planning">
        <div className="meal-tabs">
          <button
            type="button"
            className={tab === "recipes" ? "meal-tab active" : "meal-tab"}
            onClick={() => setTab("recipes")}
          >
            Recipes
          </button>
          <button
            type="button"
            className={tab === "week" ? "meal-tab active" : "meal-tab"}
            onClick={() => setTab("week")}
          >
            Weekly Plan
          </button>
          <button
            type="button"
            className={tab === "list" ? "meal-tab active" : "meal-tab"}
            onClick={() => setTab("list")}
          >
            Shopping List
          </button>
        </div>

        {tab === "recipes" ? (
          <RecipeLibrary
            recipes={recipes}
            onCreateRecipe={createRecipe}
            onUpdateRecipe={updateRecipe}
            onDeleteRecipe={deleteRecipe}
            deals={deals}
          />
        ) : null}

        {tab === "week" ? (
          <MealPlanBoard
            weekOf={weekOf}
            entries={entries}
            recipes={recipes}
            onWeekOfChange={onWeekOfChange}
            onAddEntry={onAddEntry}
            onUpdateEntry={(entryId, input) => onUpdateEntry(entryId, input)}
            onDeleteEntry={onDeleteEntry}
            marks={marks}
          />
        ) : null}

        {tab === "list" ? (
          <ShoppingListPanel
            weekOf={weekOf}
            entries={entries}
            recipes={recipes}
            buckets={buckets}
            onToggleInclude={(entryId, include) => onUpdateEntry(entryId, { include })}
            onGenerate={onGenerate}
            onNavigateToGroceries={onNavigateToGroceries}
            storeOfKey={storeOfKey}
          />
        ) : null}
      </section>
    </section>
  );
}
