import { useState } from "react";

import type {
  Bucket,
  CreateRecipeRequest,
  MealPlanDay,
  MealPlanEntry,
  MealSlot,
  Recipe,
  Todo,
  UpdateRecipeRequest,
} from "@todo-app/shared";

import { MealPlanBoard } from "./MealPlanBoard";
import { RecipeLibrary } from "./RecipeLibrary";
import { ShoppingListPanel } from "./ShoppingListPanel";

type MealPlanningViewProps = {
  weekOf: string;
  entries: MealPlanEntry[];
  recipes: Recipe[];
  buckets: Bucket[];
  todos: Todo[];
  onWeekOfChange: (value: string) => void;
  onCreateRecipe: (input: CreateRecipeRequest) => Promise<void>;
  onUpdateRecipe: (recipeId: string, input: UpdateRecipeRequest) => Promise<void>;
  onDeleteRecipe: (recipeId: string) => Promise<void>;
  onAddEntry: (input: { recipeId: string; dayOfWeek: MealPlanDay; slot: MealSlot; servingsPlanned: number }) => Promise<void>;
  onUpdateEntry: (entryId: string, input: { servingsPlanned?: number; include?: boolean }) => Promise<void>;
  onDeleteEntry: (entryId: string) => Promise<void>;
  onGenerate: () => Promise<void>;
  onToggleGroceryDone: (todo: Todo) => Promise<void>;
  onClearGroceries: (todos: Todo[]) => Promise<void>;
};

type Tab = "recipes" | "week" | "list";

export function MealPlanningView({
  weekOf,
  entries,
  recipes,
  buckets,
  todos,
  onWeekOfChange,
  onCreateRecipe,
  onUpdateRecipe,
  onDeleteRecipe,
  onAddEntry,
  onUpdateEntry,
  onDeleteEntry,
  onGenerate,
  onToggleGroceryDone,
  onClearGroceries,
}: MealPlanningViewProps) {
  const [tab, setTab] = useState<Tab>("recipes");

  return (
    <section className="card meal-planning">
      <div className="meal-tabs">
        <button type="button" className={tab === "recipes" ? "meal-tab active" : "meal-tab"} onClick={() => setTab("recipes")}>
          Recipes
        </button>
        <button type="button" className={tab === "week" ? "meal-tab active" : "meal-tab"} onClick={() => setTab("week")}>
          Weekly Plan
        </button>
        <button type="button" className={tab === "list" ? "meal-tab active" : "meal-tab"} onClick={() => setTab("list")}>
          Shopping List
        </button>
      </div>

      {tab === "recipes" ? (
        <RecipeLibrary recipes={recipes} onCreateRecipe={onCreateRecipe} onUpdateRecipe={onUpdateRecipe} onDeleteRecipe={onDeleteRecipe} />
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
          todos={todos}
          onToggleInclude={(entryId, include) => onUpdateEntry(entryId, { include })}
          onGenerate={onGenerate}
          onToggleGroceryDone={onToggleGroceryDone}
          onClearGroceries={onClearGroceries}
        />
      ) : null}
    </section>
  );
}
