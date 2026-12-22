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
import { useMealIdeas } from "../hooks/useMealIdeas";
import { useRecipeDeals } from "../hooks/useRecipeDeals";
import { dealsAnnouncement, marksByIdea, marksByRecipe, type RecipeMarks } from "../lib/recipeMarks";
import type { CartEntry } from "../lib/views";
import { MealPlanBoard } from "./MealPlanBoard";
import { readyBatch } from "./MealIdeas";
import { RecipeLibrary, type RecipeLibraryDeals, type RecipeLibraryIdeas } from "./RecipeLibrary";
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
  }) => Promise<boolean>;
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
  /** Build Kroger cart on the Shopping List tab (Phase 7 T6), when App offers it. */
  krogerCart?: CartEntry;
  /** Opens Preferences, where the Kroger store is chosen. */
  onOpenPreferences: () => void;
  /** Turns Kroger off for the user; resolves to whether it saved. Absent: not offered. */
  onTurnOffKroger?: () => Promise<boolean>;
  /** The server said the user had turned Kroger off: the app loads the choice again. */
  onKrogerTurnedOff?: () => void;
  /** The server's `features.llm`: on, the Recipes tab shows the week's meal ideas (Phase 6 T8). */
  ideasEnabled?: boolean;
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
  krogerCart,
  onOpenPreferences,
  onTurnOffKroger,
  onKrogerTurnedOff,
  ideasEnabled = false,
}: MealPlanningViewProps) {
  const [tab, setTab] = useState<Tab>("recipes");
  const { state: dealsState, refresh: refreshDeals } = useRecipeDeals(krogerEnabled, onKrogerTurnedOff);
  const response = dealsState.status === "ready" ? dealsState.response : null;
  const marks = useMemo(() => (response ? marksByRecipe(recipes, response) : NO_MARKS), [recipes, response]);
  // The week's meal ideas (T8). Asked for here, not in the Recipes tab, so a batch being written is polled
  // for while the screen is open, whichever tab shows.
  const mealIdeas = useMealIdeas(ideasEnabled);
  const ideasBatch = readyBatch(mealIdeas);
  const ideaMarks = useMemo(() => marksByIdea(ideasBatch, response), [ideasBatch, response]);
  // A batch that becomes ready while the screen is open: recipe-deals is asked again for its ideas' marks.
  const writingBatchId = useRef<string | null>(null);
  const shownBatch = mealIdeas.state.status === "ready" ? mealIdeas.state.response.batch : null;
  const shownBatchId = shownBatch?.id ?? null;
  const shownStatus = shownBatch?.status ?? null;
  useEffect(() => {
    if (shownStatus === "writing") {
      writingBatchId.current = shownBatchId;
    } else if (shownStatus === "ready" && writingBatchId.current === shownBatchId) {
      writingBatchId.current = null;
      refreshDeals();
    }
  }, [shownBatchId, shownStatus, refreshDeals]);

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
    // An idea saved as this recipe no longer counts as saved.
    if (ideasEnabled) mealIdeas.refresh();
  }

  const ideas: RecipeLibraryIdeas | undefined = ideasEnabled
    ? {
        ideas: mealIdeas,
        marks: ideaMarks,
        storeChosen: krogerEnabled && dealsState.status !== "no-store" && dealsState.status !== "opted-out",
        weekOf,
        onPlan: (recipe, day) =>
          onAddEntry({ recipeId: recipe.id, dayOfWeek: day, slot: "dinner", servingsPlanned: recipe.servings }),
      }
    : undefined;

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
            ideas={ideas}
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
            krogerCart={krogerCart}
          />
        ) : null}
      </section>
    </section>
  );
}
