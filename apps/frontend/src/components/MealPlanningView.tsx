import { useState } from "react";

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

import { MealPlanBoard } from "./MealPlanBoard";
import { RecipeLibrary } from "./RecipeLibrary";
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
  /** Where a pending line's item (by its `itemKey`) is bought, or null for Kroger (Phase 4 T13). */
  storeOfKey?: (itemKey: string) => string | null;
};

type Tab = "recipes" | "week" | "list";

/**
 * The Meal planning screen: recipes, the weekly plan and the shopping list.
 * A lazy chunk (Phase 5 T0), with its styles in MealPlanning.css. Its data
 * (useMealPlanning) stays in App and loads at sign-in; only the code waits.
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
}: MealPlanningViewProps) {
  const [tab, setTab] = useState<Tab>("recipes");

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
            onCreateRecipe={onCreateRecipe}
            onUpdateRecipe={onUpdateRecipe}
            onDeleteRecipe={onDeleteRecipe}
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
